-- Cost Analytics and Reporting: suppliers, items, exchange rates, purchase orders,
-- shipments, their charges and goods receipts (UC-CA-11…15).
-- Author: Muhammad Owais Siddiqui.
--
-- Keys at a glance
--   * Every top-level table has org_id -> organizations(id); every query filters by it first.
--   * Purchase orders and shipments have a TEXT id. Their lines, charges and receipt lines
--     are keyed by (parent id, line id), so line ids such as POL-1, L1 and C1 read the same
--     as on the paper documents and only need to be unique within their parent.
--   * cost_shipment_lines.po_line_id -> the order line it carries; cost_shipment_charges.line_id
--     -> the shipment line it belongs to (NULL = shared across lines).
--
-- Money is INTEGER cents in the row's currency, never REAL (Financial accuracy NFR).
-- Exchange rates and weights are exact decimal TEXT ('1.3720', '18.4'). Landed cost is NOT
-- stored: it is calculated on read from these facts (UC-CA-15), so it can't go stale.
-- Dates are YYYY-MM-DD text; times are UTC RFC 3339 text.

CREATE TABLE cost_suppliers (
    id            TEXT PRIMARY KEY,
    org_id        TEXT NOT NULL REFERENCES organizations (id),
    name          TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
    country       TEXT NOT NULL,
    currency      TEXT NOT NULL CHECK (currency IN ('CAD', 'USD')),
    payment_terms TEXT NOT NULL,
    UNIQUE (org_id, name)
);

CREATE TABLE cost_items (
    id        TEXT PRIMARY KEY,
    org_id    TEXT NOT NULL REFERENCES organizations (id),
    code      TEXT NOT NULL,
    name      TEXT NOT NULL,
    unit      TEXT NOT NULL,
    weight_kg TEXT NOT NULL,                                 -- per unit, decimal
    UNIQUE (org_id, code)
);

-- CAD per one unit of currency, as published on rate_date (RULE-CA-10).
CREATE TABLE cost_exchange_rates (
    org_id    TEXT NOT NULL REFERENCES organizations (id),
    currency  TEXT NOT NULL CHECK (currency IN ('USD')),
    rate_date TEXT NOT NULL,
    rate      TEXT NOT NULL,
    PRIMARY KEY (org_id, currency, rate_date)
);

CREATE TABLE cost_purchase_orders (
    id                TEXT PRIMARY KEY,
    org_id            TEXT NOT NULL REFERENCES organizations (id),
    number            TEXT NOT NULL,
    supplier_id       TEXT NOT NULL REFERENCES cost_suppliers (id),     -- RULE-CA-03
    order_date        TEXT NOT NULL,
    expected_delivery TEXT,                                             -- NULL on a draft
    currency          TEXT NOT NULL CHECK (currency IN ('CAD', 'USD')),
    provisional_rate  TEXT,                                             -- NULL for CAD
    status            TEXT NOT NULL CHECK (status IN ('draft', 'open', 'closed')),
    UNIQUE (org_id, number),
    CHECK ((currency = 'CAD') = (provisional_rate IS NULL))
);

CREATE TABLE cost_po_lines (
    purchase_order_id TEXT    NOT NULL REFERENCES cost_purchase_orders (id) ON DELETE CASCADE,
    id                TEXT    NOT NULL,
    position          INTEGER NOT NULL,
    item_id           TEXT    NOT NULL REFERENCES cost_items (id),      -- RULE-CA-03
    quantity          INTEGER NOT NULL CHECK (quantity > 0),            -- RULE-CA-04
    unit_price_cents  INTEGER NOT NULL CHECK (unit_price_cents > 0),    -- RULE-CA-04
    PRIMARY KEY (purchase_order_id, id),
    UNIQUE (purchase_order_id, item_id)                                 -- one line per item
);

CREATE TABLE cost_shipments (
    id                TEXT PRIMARY KEY,
    org_id            TEXT NOT NULL REFERENCES organizations (id),
    purchase_order_id TEXT NOT NULL REFERENCES cost_purchase_orders (id),
    carrier           TEXT NOT NULL,
    reference         TEXT NOT NULL,
    expected_arrival  TEXT NOT NULL,
    allocation_method TEXT NOT NULL DEFAULT 'value' CHECK (allocation_method IN ('value', 'weight')),
    charges_complete  INTEGER NOT NULL DEFAULT 0 CHECK (charges_complete IN (0, 1)),
    settlement_date   TEXT,
    settlement_rate   TEXT,
    CHECK ((settlement_date IS NULL) = (settlement_rate IS NULL))
);
CREATE INDEX cost_shipments_by_order ON cost_shipments (purchase_order_id);

CREATE TABLE cost_shipment_lines (
    shipment_id      TEXT    NOT NULL REFERENCES cost_shipments (id) ON DELETE CASCADE,
    id               TEXT    NOT NULL,
    position         INTEGER NOT NULL,
    po_line_id       TEXT    NOT NULL,
    quantity_shipped INTEGER NOT NULL CHECK (quantity_shipped > 0),
    PRIMARY KEY (shipment_id, id)
);

CREATE TABLE cost_shipment_charges (
    shipment_id  TEXT    NOT NULL REFERENCES cost_shipments (id) ON DELETE CASCADE,
    id           TEXT    NOT NULL,
    position     INTEGER NOT NULL,
    type         TEXT    NOT NULL CHECK (type IN ('freight', 'insurance', 'duty', 'brokerage', 'port',
                                                  'drayage', 'delivery', 'supplier-credit', 'other')),
    amount_cents INTEGER NOT NULL CHECK (amount_cents <> 0),           -- negative = supplier credit
    currency     TEXT    NOT NULL CHECK (currency IN ('CAD', 'USD')),
    invoice_ref  TEXT    NOT NULL DEFAULT '',
    line_id      TEXT,                                                  -- NULL = shared
    PRIMARY KEY (shipment_id, id),
    CHECK (type NOT IN ('duty', 'supplier-credit') OR line_id IS NOT NULL)  -- RULE-CA-08, 17
);

-- GST/HST paid on import: recorded for the bookkeeper, never part of cost (RULE-CA-09).
CREATE TABLE cost_recoverable_taxes (
    shipment_id  TEXT    NOT NULL REFERENCES cost_shipments (id) ON DELETE CASCADE,
    id           TEXT    NOT NULL,
    label        TEXT    NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    PRIMARY KEY (shipment_id, id)
);

-- Goods receipt (UC-CA-13), one per shipment, recorded on the mobile app.
CREATE TABLE cost_goods_receipts (
    shipment_id TEXT PRIMARY KEY REFERENCES cost_shipments (id) ON DELETE CASCADE,
    received_at TEXT NOT NULL,
    received_by TEXT NOT NULL,
    discrepancy TEXT
);

CREATE TABLE cost_receipt_lines (
    shipment_id      TEXT    NOT NULL REFERENCES cost_goods_receipts (shipment_id) ON DELETE CASCADE,
    shipment_line_id TEXT    NOT NULL,
    received         INTEGER NOT NULL CHECK (received >= 0),
    damaged          INTEGER NOT NULL DEFAULT 0 CHECK (damaged >= 0),
    rejected         INTEGER NOT NULL DEFAULT 0 CHECK (rejected >= 0),
    reason           TEXT,
    PRIMARY KEY (shipment_id, shipment_line_id),
    CHECK (damaged + rejected <= received)
);
