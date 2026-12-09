// Package infra implements Cost Analytics' repositories over the shared SQLite database
// with plain SQL. Every query runs through db.Q so it joins a transaction started by the
// application layer, and every top-level query filters by org_id first.
package infra

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"time"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/cost/domain"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/db"
	oam "github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
)

// Store bundles the Cost repositories over one connection.
type Store struct{ db *sql.DB }

// NewStore returns the Cost repositories over conn.
func NewStore(conn *sql.DB) *Store { return &Store{db: conn} }

func (s *Store) Catalog() domain.Catalog                { return catalogRepo{s.db} }
func (s *Store) Orders() domain.PurchaseOrderRepository { return orderRepo{s.db} }
func (s *Store) Shipments() domain.ShipmentRepository   { return shipmentRepo{s.db} }

// Tx runs a use case in one SQLite transaction.
type Tx struct{ DB *sql.DB }

func (t Tx) WithinTx(ctx context.Context, fn func(ctx context.Context) error) error {
	return db.RunInTx(ctx, t.DB, fn)
}

// NewID returns prefix-<random hex>, e.g. sup-3f9a1c2e.
func NewID(prefix string) string {
	b := make([]byte, 4)
	if _, err := rand.Read(b); err != nil {
		panic("cost/infra: reading random bytes: " + err.Error())
	}
	return prefix + "-" + hex.EncodeToString(b)
}

func nullStr(s string) any {
	if s == "" {
		return nil
	}
	return s
}

// ---------- catalog ----------

type catalogRepo struct{ db *sql.DB }

func (r catalogRepo) Suppliers(ctx context.Context, org oam.OrgID) ([]domain.Supplier, error) {
	rows, err := db.Q(ctx, r.db).QueryContext(ctx,
		`SELECT id, name, country, currency, payment_terms FROM cost_suppliers WHERE org_id = ? ORDER BY name`, string(org))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.Supplier{}
	for rows.Next() {
		var s domain.Supplier
		if err := rows.Scan(&s.ID, &s.Name, &s.Country, &s.Currency, &s.PaymentTerms); err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

func (r catalogRepo) AddSupplier(ctx context.Context, org oam.OrgID, s domain.Supplier) error {
	_, err := db.Q(ctx, r.db).ExecContext(ctx,
		`INSERT INTO cost_suppliers (id, org_id, name, country, currency, payment_terms) VALUES (?, ?, ?, ?, ?, ?)`,
		s.ID, string(org), s.Name, s.Country, string(s.Currency), s.PaymentTerms)
	return err
}

func (r catalogRepo) Items(ctx context.Context, org oam.OrgID) ([]domain.Item, error) {
	rows, err := db.Q(ctx, r.db).QueryContext(ctx,
		`SELECT id, code, name, unit, weight_kg FROM cost_items WHERE org_id = ? ORDER BY code`, string(org))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.Item{}
	for rows.Next() {
		var it domain.Item
		if err := rows.Scan(&it.ID, &it.Code, &it.Name, &it.Unit, &it.WeightKg); err != nil {
			return nil, err
		}
		out = append(out, it)
	}
	return out, rows.Err()
}

func (r catalogRepo) LatestRates(ctx context.Context, org oam.OrgID) ([]domain.ExchangeRate, error) {
	rows, err := db.Q(ctx, r.db).QueryContext(ctx, `
		SELECT currency, rate_date, rate FROM cost_exchange_rates e
		WHERE org_id = ? AND rate_date = (SELECT max(rate_date) FROM cost_exchange_rates
		                                  WHERE org_id = e.org_id AND currency = e.currency)
		ORDER BY currency`, string(org))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.ExchangeRate{}
	for rows.Next() {
		var e domain.ExchangeRate
		if err := rows.Scan(&e.Currency, &e.Date, &e.Rate); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

func (r catalogRepo) RateOn(ctx context.Context, org oam.OrgID, c domain.Currency, date string) (domain.ExchangeRate, error) {
	e := domain.ExchangeRate{Currency: c}
	err := db.Q(ctx, r.db).QueryRowContext(ctx, `
		SELECT rate_date, rate FROM cost_exchange_rates
		WHERE org_id = ? AND currency = ? AND rate_date <= ? ORDER BY rate_date DESC LIMIT 1`,
		string(org), string(c), date).Scan(&e.Date, &e.Rate)
	if errors.Is(err, sql.ErrNoRows) {
		return e, domain.ErrNotFound
	}
	return e, err
}

// ---------- purchase orders ----------

type orderRepo struct{ db *sql.DB }

const orderCols = `id, org_id, number, supplier_id, order_date, coalesce(expected_delivery, ''), currency, coalesce(provisional_rate, ''), status`

func scanOrder(row interface{ Scan(...any) error }) (domain.PurchaseOrder, error) {
	var po domain.PurchaseOrder
	err := row.Scan(&po.ID, &po.OrgID, &po.Number, &po.SupplierID, &po.OrderDate, &po.ExpectedDelivery, &po.Currency, &po.ProvisionalRate, &po.Status)
	return po, err
}

func (r orderRepo) lines(ctx context.Context, orders []domain.PurchaseOrder) error {
	for i := range orders {
		rows, err := db.Q(ctx, r.db).QueryContext(ctx,
			`SELECT id, item_id, quantity, unit_price_cents FROM cost_po_lines WHERE purchase_order_id = ? ORDER BY position`, orders[i].ID)
		if err != nil {
			return err
		}
		orders[i].Lines = []domain.OrderLine{}
		for rows.Next() {
			var l domain.OrderLine
			if err := rows.Scan(&l.ID, &l.ItemID, &l.Quantity, &l.UnitPrice); err != nil {
				rows.Close()
				return err
			}
			orders[i].Lines = append(orders[i].Lines, l)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
	}
	return nil
}

func (r orderRepo) List(ctx context.Context, org oam.OrgID) ([]domain.PurchaseOrder, error) {
	rows, err := db.Q(ctx, r.db).QueryContext(ctx,
		`SELECT `+orderCols+` FROM cost_purchase_orders WHERE org_id = ? ORDER BY order_date DESC, number DESC`, string(org))
	if err != nil {
		return nil, err
	}
	out := []domain.PurchaseOrder{}
	for rows.Next() {
		po, err := scanOrder(rows)
		if err != nil {
			rows.Close()
			return nil, err
		}
		out = append(out, po)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, r.lines(ctx, out)
}

func (r orderRepo) Get(ctx context.Context, org oam.OrgID, id string) (domain.PurchaseOrder, error) {
	po, err := scanOrder(db.Q(ctx, r.db).QueryRowContext(ctx,
		`SELECT `+orderCols+` FROM cost_purchase_orders WHERE org_id = ? AND id = ?`, string(org), id))
	if errors.Is(err, sql.ErrNoRows) {
		return po, domain.ErrNotFound
	}
	if err != nil {
		return po, err
	}
	one := []domain.PurchaseOrder{po}
	err = r.lines(ctx, one)
	return one[0], err
}

func (r orderRepo) NextNumber(ctx context.Context, org oam.OrgID) (int, error) {
	var n int
	err := db.Q(ctx, r.db).QueryRowContext(ctx, `
		SELECT coalesce(max(CAST(substr(number, 4) AS INTEGER)), 1000) + 1
		FROM cost_purchase_orders WHERE org_id = ? AND number LIKE 'PO-%'`, string(org)).Scan(&n)
	return n, err
}

func (r orderRepo) Create(ctx context.Context, po domain.PurchaseOrder) error {
	q := db.Q(ctx, r.db)
	if _, err := q.ExecContext(ctx, `
		INSERT INTO cost_purchase_orders (id, org_id, number, supplier_id, order_date, expected_delivery, currency, provisional_rate, status)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		po.ID, string(po.OrgID), po.Number, po.SupplierID, po.OrderDate, nullStr(po.ExpectedDelivery),
		string(po.Currency), nullStr(po.ProvisionalRate), string(po.Status)); err != nil {
		return fmt.Errorf("insert purchase order: %w", err)
	}
	for i, l := range po.Lines {
		if _, err := q.ExecContext(ctx, `
			INSERT INTO cost_po_lines (purchase_order_id, id, position, item_id, quantity, unit_price_cents)
			VALUES (?, ?, ?, ?, ?, ?)`, po.ID, l.ID, i+1, l.ItemID, l.Quantity, int64(l.UnitPrice)); err != nil {
			return fmt.Errorf("insert purchase order line: %w", err)
		}
	}
	return nil
}

// ---------- shipments ----------

type shipmentRepo struct{ db *sql.DB }

const shipmentCols = `id, org_id, purchase_order_id, carrier, reference, expected_arrival, allocation_method,
	charges_complete, coalesce(settlement_date, ''), coalesce(settlement_rate, '')`

func scanShipment(row interface{ Scan(...any) error }) (domain.Shipment, error) {
	var s domain.Shipment
	var complete int
	var sDate, sRate string
	err := row.Scan(&s.ID, &s.OrgID, &s.PurchaseOrderID, &s.Carrier, &s.Reference, &s.ExpectedArrival, &s.Method, &complete, &sDate, &sRate)
	s.ChargesComplete = complete == 1
	if sDate != "" {
		s.Settlement = &domain.Settlement{Date: sDate, Rate: sRate}
	}
	return s, err
}

func (r shipmentRepo) List(ctx context.Context, org oam.OrgID, purchaseOrderID string) ([]domain.Shipment, error) {
	query := `SELECT ` + shipmentCols + ` FROM cost_shipments WHERE org_id = ?`
	args := []any{string(org)}
	if purchaseOrderID != "" {
		query += ` AND purchase_order_id = ?`
		args = append(args, purchaseOrderID)
	}
	rows, err := db.Q(ctx, r.db).QueryContext(ctx, query+` ORDER BY expected_arrival DESC, id`, args...)
	if err != nil {
		return nil, err
	}
	out := []domain.Shipment{}
	for rows.Next() {
		s, err := scanShipment(rows)
		if err != nil {
			rows.Close()
			return nil, err
		}
		out = append(out, s)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for i := range out {
		if err := r.children(ctx, &out[i]); err != nil {
			return nil, err
		}
	}
	return out, nil
}

func (r shipmentRepo) Get(ctx context.Context, org oam.OrgID, id string) (domain.Shipment, error) {
	s, err := scanShipment(db.Q(ctx, r.db).QueryRowContext(ctx,
		`SELECT `+shipmentCols+` FROM cost_shipments WHERE org_id = ? AND id = ?`, string(org), id))
	if errors.Is(err, sql.ErrNoRows) {
		return s, domain.ErrNotFound
	}
	if err != nil {
		return s, err
	}
	return s, r.children(ctx, &s)
}

// children loads a shipment's lines, charges, recoverable taxes and receipt.
func (r shipmentRepo) children(ctx context.Context, s *domain.Shipment) error {
	q := db.Q(ctx, r.db)
	each := func(query string, scan func(*sql.Rows) error) error {
		rows, err := q.QueryContext(ctx, query, s.ID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			if err := scan(rows); err != nil {
				return err
			}
		}
		return rows.Err()
	}
	s.Lines, s.Charges, s.RecoverableTaxes = []domain.ShipmentLine{}, []domain.Charge{}, []domain.RecoverableTax{}
	if err := each(`SELECT id, po_line_id, quantity_shipped FROM cost_shipment_lines WHERE shipment_id = ? ORDER BY position`, func(rows *sql.Rows) error {
		var l domain.ShipmentLine
		err := rows.Scan(&l.ID, &l.OrderLineID, &l.QuantityShipped)
		s.Lines = append(s.Lines, l)
		return err
	}); err != nil {
		return err
	}
	if err := each(`SELECT id, type, amount_cents, currency, invoice_ref, coalesce(line_id, '') FROM cost_shipment_charges WHERE shipment_id = ? ORDER BY position`, func(rows *sql.Rows) error {
		var c domain.Charge
		err := rows.Scan(&c.ID, &c.Type, &c.Amount, &c.Currency, &c.InvoiceRef, &c.LineID)
		s.Charges = append(s.Charges, c)
		return err
	}); err != nil {
		return err
	}
	if err := each(`SELECT id, label, amount_cents FROM cost_recoverable_taxes WHERE shipment_id = ? ORDER BY id`, func(rows *sql.Rows) error {
		var t domain.RecoverableTax
		err := rows.Scan(&t.ID, &t.Label, &t.Amount)
		s.RecoverableTaxes = append(s.RecoverableTaxes, t)
		return err
	}); err != nil {
		return err
	}

	var rec domain.Receipt
	var at string
	err := q.QueryRowContext(ctx, `SELECT received_at, received_by, coalesce(discrepancy, '') FROM cost_goods_receipts WHERE shipment_id = ?`, s.ID).
		Scan(&at, &rec.ReceivedBy, &rec.Discrepancy)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if rec.ReceivedAt, err = time.Parse(time.RFC3339, at); err != nil {
		return fmt.Errorf("receipt %s time: %w", s.ID, err)
	}
	if err := each(`SELECT shipment_line_id, received, damaged, rejected, coalesce(reason, '') FROM cost_receipt_lines WHERE shipment_id = ? ORDER BY shipment_line_id`, func(rows *sql.Rows) error {
		var l domain.ReceiptLine
		err := rows.Scan(&l.ShipmentLineID, &l.Received, &l.Damaged, &l.Rejected, &l.Reason)
		rec.Lines = append(rec.Lines, l)
		return err
	}); err != nil {
		return err
	}
	s.Receipt = &rec
	return nil
}

func (r shipmentRepo) NextNumber(ctx context.Context, org oam.OrgID) (int, error) {
	var n int
	err := db.Q(ctx, r.db).QueryRowContext(ctx, `
		SELECT coalesce(max(CAST(substr(id, 5) AS INTEGER)), 0) + 1
		FROM cost_shipments WHERE org_id = ? AND id LIKE 'shp-%'`, string(org)).Scan(&n)
	return n, err
}

func (r shipmentRepo) Create(ctx context.Context, s domain.Shipment) error {
	q := db.Q(ctx, r.db)
	if _, err := q.ExecContext(ctx, `
		INSERT INTO cost_shipments (id, org_id, purchase_order_id, carrier, reference, expected_arrival, allocation_method)
		VALUES (?, ?, ?, ?, ?, ?, ?)`,
		s.ID, string(s.OrgID), s.PurchaseOrderID, s.Carrier, s.Reference, s.ExpectedArrival, string(s.Method)); err != nil {
		return fmt.Errorf("insert shipment: %w", err)
	}
	for i, l := range s.Lines {
		if _, err := q.ExecContext(ctx, `
			INSERT INTO cost_shipment_lines (shipment_id, id, position, po_line_id, quantity_shipped)
			VALUES (?, ?, ?, ?, ?)`, s.ID, l.ID, i+1, l.OrderLineID, l.QuantityShipped); err != nil {
			return fmt.Errorf("insert shipment line: %w", err)
		}
	}
	return nil
}

func (r shipmentRepo) Save(ctx context.Context, s domain.Shipment) error {
	q := db.Q(ctx, r.db)
	var sDate, sRate any
	if s.Settlement != nil {
		sDate, sRate = s.Settlement.Date, s.Settlement.Rate
	}
	complete := 0
	if s.ChargesComplete {
		complete = 1
	}
	res, err := q.ExecContext(ctx, `
		UPDATE cost_shipments SET allocation_method = ?, charges_complete = ?, settlement_date = ?, settlement_rate = ?
		WHERE org_id = ? AND id = ?`, string(s.Method), complete, sDate, sRate, string(s.OrgID), s.ID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return domain.ErrNotFound
	}
	// Recorded charges are immutable (RULE-CA-13): only new ones are inserted.
	for i, c := range s.Charges {
		if _, err := q.ExecContext(ctx, `
			INSERT INTO cost_shipment_charges (shipment_id, id, position, type, amount_cents, currency, invoice_ref, line_id)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (shipment_id, id) DO NOTHING`,
			s.ID, c.ID, i+1, string(c.Type), int64(c.Amount), string(c.Currency), c.InvoiceRef, nullStr(c.LineID)); err != nil {
			return fmt.Errorf("insert charge: %w", err)
		}
	}
	// One receipt per shipment (UC-CA-13 extension 8b): stored once, never overwritten.
	if r := s.Receipt; r != nil {
		res, err := q.ExecContext(ctx, `
			INSERT INTO cost_goods_receipts (shipment_id, received_at, received_by, discrepancy)
			VALUES (?, ?, ?, ?) ON CONFLICT (shipment_id) DO NOTHING`,
			s.ID, r.ReceivedAt.UTC().Format(time.RFC3339), r.ReceivedBy, nullStr(r.Discrepancy))
		if err != nil {
			return fmt.Errorf("insert receipt: %w", err)
		}
		if n, _ := res.RowsAffected(); n == 1 {
			for _, l := range r.Lines {
				if _, err := q.ExecContext(ctx, `
					INSERT INTO cost_receipt_lines (shipment_id, shipment_line_id, received, damaged, rejected, reason)
					VALUES (?, ?, ?, ?, ?, ?)`,
					s.ID, l.ShipmentLineID, l.Received, l.Damaged, l.Rejected, nullStr(l.Reason)); err != nil {
					return fmt.Errorf("insert receipt line: %w", err)
				}
			}
		}
	}
	return nil
}
