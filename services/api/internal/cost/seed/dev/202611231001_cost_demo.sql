-- Demo cost data for develop: the Inception prototype's sample orders and shipments.
-- SHP-0007 is the worked example in UC-CA-15; its figures are checked to the cent in
-- internal/cost/domain/landed_cost_test.go.

INSERT INTO cost_suppliers (id, org_id, name, country, currency, payment_terms) VALUES
    ('SUP-01', 'org-invex', 'Lagos Agro Exports Ltd', 'Nigeria', 'USD', 'Net 30'),
    ('SUP-02', 'org-invex', 'Northern Packaging Co.', 'Canada',  'CAD', 'Net 15'),
    ('SUP-03', 'org-invex', 'Accra Spice Traders',    'Ghana',   'USD', 'Net 60');

INSERT INTO cost_items (id, org_id, code, name, unit, weight_kg) VALUES
    ('ITM-YAM',  'org-invex', 'RM-1001', 'Yam flour',          '25 kg bag',     '25'),
    ('ITM-CAS',  'org-invex', 'RM-1002', 'Cassava flour',      '25 kg bag',     '25'),
    ('ITM-PALM', 'org-invex', 'RM-1010', 'Red palm oil',       '20 L jerrycan', '18.4'),
    ('ITM-FILM', 'org-invex', 'PK-2001', 'Printed pouch film', 'roll',          '22'),
    ('ITM-CTN',  'org-invex', 'PK-2010', 'Shipping carton',    'each',          '0.35');

INSERT INTO cost_exchange_rates (org_id, currency, rate_date, rate) VALUES
    ('org-invex', 'USD', '2026-08-24', '1.3650'),
    ('org-invex', 'USD', '2026-09-21', '1.3685'),
    ('org-invex', 'USD', '2026-10-16', '1.3702');

INSERT INTO cost_purchase_orders (id, org_id, number, supplier_id, order_date, expected_delivery, currency, provisional_rate, status) VALUES
    ('po-1042', 'org-invex', 'PO-1042', 'SUP-01', '2026-08-24', '2026-09-28', 'USD', '1.3650', 'closed'),
    ('po-1045', 'org-invex', 'PO-1045', 'SUP-01', '2026-09-21', '2026-10-27', 'USD', '1.3685', 'open'),
    ('po-1046', 'org-invex', 'PO-1046', 'SUP-02', '2026-10-05', '2026-10-14', 'CAD', NULL,     'open'),
    ('po-1047', 'org-invex', 'PO-1047', 'SUP-03', '2026-10-16', '2026-11-20', 'USD', '1.3702', 'draft');

INSERT INTO cost_po_lines (purchase_order_id, id, position, item_id, quantity, unit_price_cents) VALUES
    ('po-1042', 'POL-1', 1, 'ITM-YAM',  400, 1850),
    ('po-1042', 'POL-2', 2, 'ITM-CAS',  300, 1400),
    ('po-1042', 'POL-3', 3, 'ITM-PALM', 200, 3200),
    ('po-1045', 'POL-1', 1, 'ITM-YAM',  300, 1875),
    ('po-1045', 'POL-2', 2, 'ITM-PALM', 150, 3250),
    ('po-1046', 'POL-1', 1, 'ITM-FILM', 40,  8600),
    ('po-1046', 'POL-2', 2, 'ITM-CTN',  2000, 92),
    ('po-1047', 'POL-1', 1, 'ITM-PALM', 120, 3310);

INSERT INTO cost_shipments (id, org_id, purchase_order_id, carrier, reference, expected_arrival, allocation_method, charges_complete, settlement_date, settlement_rate) VALUES
    ('shp-0007', 'org-invex', 'po-1042', 'Maersk',                   'MSKU 482913-7', '2026-09-29', 'value', 1, '2026-10-08', '1.3720'),
    ('shp-0009', 'org-invex', 'po-1045', 'CMA CGM',                  'CMAU 771045-2', '2026-10-27', 'value', 0, NULL, NULL),
    ('shp-0010', 'org-invex', 'po-1046', 'Northern Packaging fleet', 'NPC-DEL-5531',  '2026-10-14', 'value', 0, NULL, NULL);

INSERT INTO cost_shipment_lines (shipment_id, id, position, po_line_id, quantity_shipped) VALUES
    ('shp-0007', 'L1', 1, 'POL-1', 400),
    ('shp-0007', 'L2', 2, 'POL-2', 300),
    ('shp-0007', 'L3', 3, 'POL-3', 200),
    ('shp-0009', 'L1', 1, 'POL-1', 300),
    ('shp-0009', 'L2', 2, 'POL-2', 150),
    ('shp-0010', 'L1', 1, 'POL-1', 40),
    ('shp-0010', 'L2', 2, 'POL-2', 2000);

INSERT INTO cost_shipment_charges (shipment_id, id, position, type, amount_cents, currency, invoice_ref, line_id) VALUES
    ('shp-0007', 'C1', 1, 'freight',   320000, 'USD', 'FWD-88231',    NULL),
    ('shp-0007', 'C2', 2, 'insurance',  18000, 'USD', 'INS-5520',     NULL),
    ('shp-0007', 'C3', 3, 'duty',      124000, 'CAD', 'B3-21987',     'L3'),
    ('shp-0007', 'C4', 4, 'brokerage',  42500, 'CAD', 'BRK-3307',     NULL),
    ('shp-0007', 'C5', 5, 'port',       31000, 'CAD', 'PRT-1180',     NULL),
    ('shp-0007', 'C6', 6, 'drayage',    65000, 'CAD', 'DRY-0451',     NULL),
    ('shp-0009', 'C1', 1, 'freight',   260000, 'USD', 'FWD-88907',    NULL),
    ('shp-0009', 'C2', 2, 'insurance',  14000, 'USD', 'INS-5601',     NULL),
    ('shp-0010', 'C1', 1, 'delivery',   18000, 'CAD', 'NPC-INV-2290', NULL);

INSERT INTO cost_recoverable_taxes (shipment_id, id, label, amount_cents) VALUES
    ('shp-0007', 'T1', 'GST on import (recoverable)', 129050),
    ('shp-0010', 'T1', 'HST (recoverable)',            70980);

INSERT INTO cost_goods_receipts (shipment_id, received_at, received_by, discrepancy) VALUES
    ('shp-0007', '2026-09-29T14:40:00Z', 'Receiving supervisor', NULL),
    ('shp-0010', '2026-10-14T18:05:00Z', 'Receiving supervisor', 'Cartons: 1,950 received against 2,000 shipped (2.5% short). Bookkeeper notified.');

INSERT INTO cost_receipt_lines (shipment_id, shipment_line_id, received, damaged, rejected, reason) VALUES
    ('shp-0007', 'L1', 400, 6, 0, 'Torn bags'),
    ('shp-0007', 'L2', 300, 0, 0, NULL),
    ('shp-0007', 'L3', 200, 2, 0, 'Leaking jerrycans'),
    ('shp-0010', 'L1', 40,  1, 0, 'Crushed core'),
    ('shp-0010', 'L2', 1950, 0, 0, NULL);
