-- БЕЗОПАСНОСТЬ (defense-in-depth): SKU отслеживаемого товара кладёт клиент.
-- Через TMA он всегда числовой (parseProductUrl), но под своим JWT юзер может
-- вставить строку напрямую в PostgREST. Скрапер потом подставляет SKU в URL/curl.
-- Хост запроса захардкожен (SSRF на чужой хост невозможен), execFile без shell
-- (нет shell-инъекции), но мусорный SKU всё равно нежелателен в запросе.
-- Ограничиваем SKU цифрами на уровне БД — у источника, для всех клиентов.
--
-- NOT VALID: применяется ко всем НОВЫМ insert/update сразу, существующие строки
-- (все уже числовые из TMA) не перепроверяет → миграция не упадёт на легаси.

alter table public.tracked_products drop constraint if exists tracked_products_sku_numeric;
alter table public.tracked_products
  add constraint tracked_products_sku_numeric
  check (sku ~ '^[0-9]{4,20}$') not valid;
