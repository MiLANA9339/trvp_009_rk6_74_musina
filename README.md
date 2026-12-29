# ТРВП-009: формирование заказов склада
Запуск: нужны Node.js 18+ и запущенный MySQL. Настройки БД — db_config.json.

    npm install
    npm start

Открыть http://127.0.0.1:3000. Таблицы zk_* создаются сами.

## REST API
| Метод | Адрес | Действие |
|---|---|---|
| GET | /api/state | дата, остатки, заказы, позиции |
| POST | /api/orders | добавить заказ {customer, date} |
| PUT | /api/orders/:id | изменить заказ |
| DELETE | /api/orders/:id | удалить заказ |
| POST | /api/orders/:id/items | добавить позицию {goodId, qty} |
| PATCH | /api/items/:id | изменить или перенести {goodId, qty, orderId} |
| DELETE | /api/items/:id | удалить позицию |
| POST | /api/day/next | перейти на день вперёд |

«Свободно» = остаток на складе минус количество во всех заказах.
