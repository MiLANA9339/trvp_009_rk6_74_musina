const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;' }[c]));
let state;

function warn(text) { $('#warn p').textContent = text; if (!$('#warn').open) $('#warn').showModal(); }

async function api(method, url, body) {
  try {
    const res = await fetch('/api' + url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    return data;
  } catch (e) { warn(e.message); return null; }
}

async function load() {
  state = await api('GET', '/state') || state;
  if (state) render();
}
const send = async (...args) => { const r = await api(...args); await load(); return r; };

const goodOptions = sel => state.goods.map(g =>
  `<option value="${g.id}" ${g.id === sel ? 'selected' : ''}>${esc(g.name)}</option>`).join('');

function itemRow(i) {
  const others = state.orders.filter(o => o.id !== i.orderId).map(o =>
    `<option value="${o.id}">${esc(o.customer)}, ${o.date}</option>`).join('');
  return `<form class="row" data-item="${i.id}"><small title="${i.id}">${i.id.slice(0, 8)}</small>
    <select name="goodId">${goodOptions(i.goodId)}</select>
    <input name="qty" type="number" min="1" step="1" value="${i.qty}" required>
    <button>Сохранить</button>
    <select class="move"><option value="">Перенести в…</option>${others}</select>
    <button type="button" class="del">Удалить</button></form>`;
}

function render() {
  $('#today').textContent = state.date;
  $('#new-order').date.min = state.date;
  $('#goods').innerHTML = '<tr><th>Товар</th><th>На складе</th><th>Свободно</th></tr>' +
    state.goods.map(g => `<tr><td>${esc(g.name)}</td><td>${g.stock}</td><td>${g.free}</td></tr>`).join('');
  $('#orders').innerHTML = state.orders.map(o => `<article data-order="${o.id}">
    <small>ID: ${o.id}</small>
    <form class="edit"><input name="customer" value="${esc(o.customer)}" required maxlength="200">
      <input name="date" type="date" value="${o.date}" min="${state.date}" required>
      <button>Сохранить</button><button type="button" class="del">Удалить заказ</button></form>
    ${state.items.filter(i => i.orderId === o.id).map(itemRow).join('')}
    <form class="add"><select name="goodId">${goodOptions()}</select>
      <input name="qty" type="number" min="1" step="1" value="1" required><button>Добавить позицию</button></form>
  </article>`).join('') || '<p>Заказов пока нет. Добавьте первый.</p>';
}

document.addEventListener('submit', async e => {
  const f = e.target;
  if (f.method === 'dialog') return;
  e.preventDefault();
  const data = Object.fromEntries(new FormData(f));
  if (data.qty) data.qty = Number(data.qty);
  const order = f.closest('article')?.dataset.order;
  if (f.id === 'new-order') { if (await send('POST', '/orders', data)) f.reset(); }
  else if (f.dataset.item) send('PATCH', '/items/' + f.dataset.item, data);
  else if (f.className === 'edit') send('PUT', '/orders/' + order, data);
  else send('POST', `/orders/${order}/items`, data);
});

document.addEventListener('click', e => {
  if (!e.target.matches('.del')) return;
  const item = e.target.closest('[data-item]');
  send('DELETE', item ? '/items/' + item.dataset.item : '/orders/' + e.target.closest('article').dataset.order);
});
document.addEventListener('change', e => {
  if (e.target.matches('.move') && e.target.value)
    send('PATCH', '/items/' + e.target.closest('[data-item]').dataset.item, { orderId: e.target.value });
});
$('#next').onclick = () => send('POST', '/day/next');
load();
