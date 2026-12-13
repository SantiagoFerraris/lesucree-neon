-- Datos de ejemplo (ficticios) para probar sin tocar datos reales.
INSERT INTO categories (value, label, sort_order, visible) VALUES
 ('tortas','Tortas',1,true),('cookies','Cookies',2,true),('boxes','Boxes',3,true),('mesa_dulce','Mesa dulce',4,false);

INSERT INTO products (id, name, description, price, category, image_url, featured, sort_order, global_sort_order) VALUES
 ('11111111-1111-4111-8111-111111111111','Torta Oreo','Torta con crema y galletitas',18000,'tortas',NULL,true,1,1),
 ('22222222-2222-4222-8222-222222222222','Cookie XL','Cookie grande de chocolate',2500,'cookies',NULL,false,1,2),
 ('33333333-3333-4333-8333-333333333333','Box x6 cookies','Seis cookies surtidas',13000,'boxes',NULL,false,1,3);
INSERT INTO products (id, name, price, category, status, sort_order) VALUES
 ('44444444-4444-4444-8444-444444444444','Producto oculto',1000,'tortas','oculto',9);
INSERT INTO products (id, name, price, category, active, sort_order) VALUES
 ('55555555-5555-4555-8555-555555555555','Producto inactivo',1000,'tortas',false,9);

INSERT INTO product_variants (id, product_id, label, price, sort_order) VALUES
 ('a1111111-1111-4111-8111-111111111111','11111111-1111-4111-8111-111111111111','Chica (8 porc.)',18000,1),
 ('a2222222-2222-4222-8222-222222222222','11111111-1111-4111-8111-111111111111','Grande (16 porc.)',30000,2);

INSERT INTO site_settings (key, value) VALUES
 ('max_orders_per_day','3'),('min_deposit_percentage','30'),('max_deposit_percentage','70');

INSERT INTO blocked_dates (date, reason) VALUES ('2099-01-01','Feriado de prueba');

-- Promo vigente 20% sobre Cookie XL
INSERT INTO promotions (id, name, title, banner_text, discount_type, discount_value, is_active, start_date, end_date, status) VALUES
 ('b1111111-1111-4111-8111-111111111111','Cookies -20%','Cookies -20%','Esta semana cookies con 20% off','percentage',20,true,now() - interval '1 day', now() + interval '3650 days','active');
INSERT INTO promotion_products (promotion_id, product_id) VALUES
 ('b1111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222');

INSERT INTO coupons (id, code, discount_type, discount_value, max_uses, minimum_purchase_amount, single_use) VALUES
 ('c1111111-1111-4111-8111-111111111111','DULCE10','percentage',10,2,0,true),
 ('c2222222-2222-4222-8222-222222222222','FIJO500','fixed',500,NULL,0,false);
