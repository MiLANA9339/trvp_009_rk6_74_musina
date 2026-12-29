const express = require('express');
const mysql = require('mysql2/promise');
const { randomUUID } = require('crypto');
const pool = mysql.createPool({ ...require('./db_config.json'), dateStrings: true });
const q = async (db, sql, p) => (await db.query(sql, p))[0];

class AppError extends Error { constructor(m, status = 409) { super(m); this.status = status; } }

// Транзакция (аналог DBContextManager). Блокировка строки zk_state не даёт
// двум запросам одновременно занять один и тот же остаток.
async function tx(fn) {
  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    const [s] = await q(c, 'SELECT cur_date FROM zk_state WHERE id=1 FOR UPDATE');
    const result = await fn(c, s.cur_date);
    await c.commit();
    return result;
  } catch (e) { await c.rollback(); throw e; }
  finally { c.release(); }
}

async function init() {
  for (const sql of [
    'CREATE TABLE IF NOT EXISTS zk_state (id INT PRIMARY KEY, cur_date DATE NOT NULL)',
    'CREATE TABLE IF NOT EXISTS zk_goods (id CHAR(36) PRIMARY KEY, name VARCHAR(200) NOT NULL, stock INT NOT NULL)',
    'CREATE TABLE IF NOT EXISTS zk_orders (id CHAR(36) PRIMARY KEY, customer VARCHAR(200) NOT NULL, order_date DATE NOT NULL)',
    `CREATE TABLE IF NOT EXISTS zk_items (id CHAR(36) PRIMARY KEY, order_id CHAR(36) NOT NULL,
      good_id CHAR(36) NOT NULL, qty INT NOT NULL,
      FOREIGN KEY (order_id) REFERENCES zk_orders(id) ON DELETE CASCADE,
      FOREIGN KEY (good_id) REFERENCES zk_goods(id))`,
    'INSERT IGNORE INTO zk_state VALUES (1, CURDATE())',
  ]) await pool.query(sql);

  await tx(async c => {
    const [{ n }] = await q(c, 'SELECT COUNT(*) n FROM zk_goods');
    if (!n) {
      // Номенклатура берётся из таблиц detail/nomen курсовой, если они есть
      let rows = [];
      try {
        rows = await q(c, `SELECT n.n_name name, SUM(d.d_count) stock FROM detail d
          JOIN nomen n ON d.n_id=n.nom_id GROUP BY n.n_name`);
      } catch { console.log('Таблицы detail/nomen не найдены, использую демо-данные'); }
      if (!rows.length) rows = [['Болт М8', 500], ['Гайка М8', 400], ['Подшипник 6204', 40], ['Шестерня', 25]]
        .map(([name, stock]) => ({ name, stock }));
      for (const r of rows) await q(c, 'INSERT INTO zk_goods VALUES (?,?,?)', [randomUUID(), r.name, r.stock]);
    }
    // Удаление просроченных заказов при запуске
    await q(c, 'UPDATE zk_state SET cur_date=GREATEST(cur_date, CURDATE())');
    await q(c, 'DELETE FROM zk_orders WHERE order_date < (SELECT cur_date FROM zk_state WHERE id=1)');
  });
}

function orderData(body, today) {
  const customer = String(body.customer || '').trim(), date = String(body.date || '');
  if (!customer || customer.length > 200) throw new AppError('Укажите ФИО заказчика', 400);
  const d = new Date(date);
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || isNaN(d) || d.toISOString().slice(0, 10) !== date)
    throw new AppError('Укажите корректную дату заказа', 400);
  if (date < today) throw new AppError('Дата заказа не может быть меньше текущей');
  return [customer, date];
}

async function checkItem(c, orderId, goodId, qty, itemId = '') {
  if (!Number.isInteger(qty) || qty < 1) throw new AppError('Количество должно быть целым числом больше 0', 400);
  if (!(await q(c, 'SELECT id FROM zk_orders WHERE id=?', [orderId])).length) throw new AppError('Заказ не найден', 404);
  const [g] = await q(c, 'SELECT name, stock FROM zk_goods WHERE id=?', [goodId]);
  if (!g) throw new AppError('Товар не найден', 404);
  const [{ used }] = await q(c, 'SELECT COALESCE(SUM(qty),0) used FROM zk_items WHERE good_id=? AND id<>?', [goodId, itemId]);
  const free = g.stock - Number(used);
  if (qty > free) throw new AppError(`Недостаточно товара «${g.name}»: доступно ${free}, запрошено ${qty}`);
}

const found = r => { if (!r.affectedRows) throw new AppError('Запись не найдена', 404); };
const route = fn => (req, res, next) => fn(req).then(data => res.json(data ?? { ok: true })).catch(next);
const app = express();
app.use(express.json(), express.static(__dirname + '/public'));

app.get('/api/state', route(() => tx(async (c, date) => ({
  date,
  goods: await q(c, `SELECT g.id, g.name, g.stock,
    g.stock - CAST(COALESCE(SUM(i.qty),0) AS SIGNED) free
    FROM zk_goods g LEFT JOIN zk_items i ON i.good_id=g.id GROUP BY g.id, g.name, g.stock ORDER BY g.name`),
  orders: await q(c, 'SELECT id, customer, order_date date FROM zk_orders ORDER BY order_date, customer'),
  items: await q(c, 'SELECT id, order_id orderId, good_id goodId, qty FROM zk_items'),
}))));

app.post('/api/orders', route(req => tx(async (c, today) => {
  const id = randomUUID();
  await q(c, 'INSERT INTO zk_orders VALUES (?,?,?)', [id, ...orderData(req.body, today)]);
  return { id };
})));
app.put('/api/orders/:id', route(req => tx(async (c, today) => {
  found(await q(c, 'UPDATE zk_orders SET customer=?, order_date=? WHERE id=?', [...orderData(req.body, today), req.params.id]));
})));
app.delete('/api/orders/:id', route(req => tx(async c => {
  found(await q(c, 'DELETE FROM zk_orders WHERE id=?', [req.params.id]));
})));

app.post('/api/orders/:id/items', route(req => tx(async c => {
  const id = randomUUID(), { goodId, qty } = req.body;
  await checkItem(c, req.params.id, goodId, qty);
  await q(c, 'INSERT INTO zk_items VALUES (?,?,?,?)', [id, req.params.id, goodId, qty]);
  return { id };
})));
// Изменение позиции и перенос в другой заказ (orderId)
app.patch('/api/items/:id', route(req => tx(async c => {
  const [old] = await q(c, 'SELECT order_id orderId, good_id goodId, qty FROM zk_items WHERE id=?', [req.params.id]);
  if (!old) throw new AppError('Позиция не найдена', 404);
  const n = { ...old, ...req.body };
  await checkItem(c, n.orderId, n.goodId, n.qty, req.params.id);
  await q(c, 'UPDATE zk_items SET order_id=?, good_id=?, qty=? WHERE id=?', [n.orderId, n.goodId, n.qty, req.params.id]);
})));
app.delete('/api/items/:id', route(req => tx(async c => {
  found(await q(c, 'DELETE FROM zk_items WHERE id=?', [req.params.id]));
})));

// Следующий день: отгрузка, смена даты, приход товара
app.post('/api/day/next', route(() => tx(async (c, today) => {
  const sold = await q(c, `SELECT i.good_id id, SUM(i.qty) qty FROM zk_items i
    JOIN zk_orders o ON o.id=i.order_id WHERE o.order_date=? GROUP BY i.good_id`, [today]);
  for (const s of sold) await q(c, 'UPDATE zk_goods SET stock=stock-? WHERE id=?', [Number(s.qty), s.id]);
  await q(c, 'DELETE FROM zk_orders WHERE order_date<=?', [today]);
  await q(c, 'UPDATE zk_state SET cur_date=DATE_ADD(cur_date, INTERVAL 1 DAY)');
  await q(c, 'UPDATE zk_goods SET stock=stock+FLOOR(RAND()*11)');
})));

app.use((e, req, res, next) => {
  if (!e.status) console.error(e);
  res.status(e.status || 500).json({ error: e.status ? e.message : 'Ошибка сервера' });
});

init().then(() => app.listen(3000, '127.0.0.1', () => console.log('http://127.0.0.1:3000')))
  .catch(e => { console.error('Ошибка запуска:', e.message); process.exit(1); });
