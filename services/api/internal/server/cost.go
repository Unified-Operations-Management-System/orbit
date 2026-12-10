package server

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"time"

	openapi_types "github.com/oapi-codegen/runtime/types"

	costapp "github.com/Unified-Operations-Management-System/orbit/services/api/internal/cost/app"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/cost/domain"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oapi"
)

// Cost Analytics operations. Each handler takes the caller from the context, delegates to
// costapp.Service and maps domain errors to problem responses; no business rules live here.
// The landed cost is calculated by the domain on every read (UC-CA-15).

// costError maps a Cost error to its HTTP status and problem body; 0 means unexpected.
func costError(err error) (int, oapi.Problem) {
	var ve domain.ValidationError
	switch {
	case errors.Is(err, domain.ErrForbidden):
		return http.StatusForbidden, problem(http.StatusForbidden, err)
	case errors.Is(err, domain.ErrNotFound):
		return http.StatusNotFound, problem(http.StatusNotFound, err)
	case errors.Is(err, domain.ErrFinal), errors.Is(err, domain.ErrAlreadyReceived):
		return http.StatusConflict, problem(http.StatusConflict, err)
	case errors.As(err, &ve):
		p := problem(http.StatusUnprocessableEntity, errors.New("validation failed"))
		p.Errors = &[]oapi.FieldError{{Location: "body." + ve.Field, Message: ve.Message}}
		return http.StatusUnprocessableEntity, p
	}
	return 0, oapi.Problem{}
}

// ---------- reference data ----------

func (s *Server) ListCostSuppliers(ctx context.Context, _ oapi.ListCostSuppliersRequestObject) (oapi.ListCostSuppliersResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.ListCostSuppliers401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	list, err := s.cost.Suppliers(ctx, p)
	if err != nil {
		if status, pr := costError(err); status == http.StatusForbidden {
			return oapi.ListCostSuppliers403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(pr)}, nil
		}
		return nil, err
	}
	out := make(oapi.ListCostSuppliers200JSONResponse, 0, len(list))
	for _, x := range list {
		out = append(out, toSupplier(x))
	}
	return out, nil
}

func (s *Server) CreateCostSupplier(ctx context.Context, req oapi.CreateCostSupplierRequestObject) (oapi.CreateCostSupplierResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.CreateCostSupplier401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	b := req.Body
	sup, err := s.cost.AddSupplier(ctx, p, domain.Supplier{Name: b.Name, Country: deref(b.Country), Currency: domain.Currency(b.Currency), PaymentTerms: b.PaymentTerms})
	if err == nil {
		return oapi.CreateCostSupplier201JSONResponse(toSupplier(sup)), nil
	}
	switch status, pr := costError(err); status {
	case http.StatusForbidden:
		return oapi.CreateCostSupplier403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusUnprocessableEntity:
		return oapi.CreateCostSupplier422ApplicationProblemPlusJSONResponse{ValidationFailedApplicationProblemPlusJSONResponse: oapi.ValidationFailedApplicationProblemPlusJSONResponse(pr)}, nil
	}
	return nil, err
}

func (s *Server) ListCostItems(ctx context.Context, _ oapi.ListCostItemsRequestObject) (oapi.ListCostItemsResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.ListCostItems401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	list, err := s.cost.Items(ctx, p)
	if err != nil {
		if status, pr := costError(err); status == http.StatusForbidden {
			return oapi.ListCostItems403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(pr)}, nil
		}
		return nil, err
	}
	out := make(oapi.ListCostItems200JSONResponse, 0, len(list))
	for _, it := range list {
		kg, err := domain.ParseDecimal(it.WeightKg)
		if err != nil {
			return nil, err
		}
		w, _ := kg.Float32()
		out = append(out, oapi.Item{Id: it.ID, Code: it.Code, Name: it.Name, Unit: it.Unit, WeightKg: w})
	}
	return out, nil
}

func (s *Server) ListExchangeRates(ctx context.Context, _ oapi.ListExchangeRatesRequestObject) (oapi.ListExchangeRatesResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.ListExchangeRates401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	list, err := s.cost.ExchangeRates(ctx, p)
	if err != nil {
		if status, pr := costError(err); status == http.StatusForbidden {
			return oapi.ListExchangeRates403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(pr)}, nil
		}
		return nil, err
	}
	out := make(oapi.ListExchangeRates200JSONResponse, 0, len(list))
	for _, e := range list {
		out = append(out, oapi.ExchangeRate{Currency: oapi.CurrencyCode(e.Currency), Rate: e.Rate, Date: date(e.Date)})
	}
	return out, nil
}

// ---------- purchase orders (UC-CA-11) ----------

func (s *Server) ListPurchaseOrders(ctx context.Context, _ oapi.ListPurchaseOrdersRequestObject) (oapi.ListPurchaseOrdersResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.ListPurchaseOrders401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	list, err := s.cost.PurchaseOrders(ctx, p)
	if err != nil {
		if status, pr := costError(err); status == http.StatusForbidden {
			return oapi.ListPurchaseOrders403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(pr)}, nil
		}
		return nil, err
	}
	out := make(oapi.ListPurchaseOrders200JSONResponse, 0, len(list))
	for _, po := range list {
		out = append(out, toPurchaseOrder(po))
	}
	return out, nil
}

func (s *Server) GetPurchaseOrder(ctx context.Context, req oapi.GetPurchaseOrderRequestObject) (oapi.GetPurchaseOrderResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.GetPurchaseOrder401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	po, err := s.cost.PurchaseOrder(ctx, p, req.PurchaseOrderId)
	if err == nil {
		return oapi.GetPurchaseOrder200JSONResponse(toPurchaseOrder(po)), nil
	}
	switch status, pr := costError(err); status {
	case http.StatusForbidden:
		return oapi.GetPurchaseOrder403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusNotFound:
		return oapi.GetPurchaseOrder404ApplicationProblemPlusJSONResponse{NotFoundApplicationProblemPlusJSONResponse: oapi.NotFoundApplicationProblemPlusJSONResponse(pr)}, nil
	}
	return nil, err
}

func (s *Server) CreatePurchaseOrder(ctx context.Context, req oapi.CreatePurchaseOrderRequestObject) (oapi.CreatePurchaseOrderResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.CreatePurchaseOrder401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	b := req.Body
	in := domain.NewOrder{SupplierID: b.SupplierId, Currency: domain.Currency(b.Currency), Status: domain.OrderStatus(b.Status)}
	if b.ExpectedDelivery != nil {
		in.ExpectedDelivery = b.ExpectedDelivery.Format(time.DateOnly)
	}
	var err error
	for i, l := range b.Lines {
		price, perr := domain.ParseMoney(l.UnitPrice)
		if perr != nil {
			err = domain.ValidationError{Field: "lines." + strconv.Itoa(i) + ".unitPrice", Message: "Enter the unit price as an amount, e.g. 18.50."}
			break
		}
		in.Lines = append(in.Lines, domain.NewOrderLine{ItemID: l.ItemId, Quantity: l.Quantity, UnitPrice: price})
	}
	var po domain.PurchaseOrder
	if err == nil {
		po, err = s.cost.CreatePurchaseOrder(ctx, p, in)
	}
	if err == nil {
		return oapi.CreatePurchaseOrder201JSONResponse(toPurchaseOrder(po)), nil
	}
	switch status, pr := costError(err); status {
	case http.StatusForbidden:
		return oapi.CreatePurchaseOrder403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusUnprocessableEntity:
		return oapi.CreatePurchaseOrder422ApplicationProblemPlusJSONResponse{ValidationFailedApplicationProblemPlusJSONResponse: oapi.ValidationFailedApplicationProblemPlusJSONResponse(pr)}, nil
	}
	return nil, err
}

// ---------- shipments (UC-CA-12, 14, 15) ----------

func (s *Server) ListShipments(ctx context.Context, req oapi.ListShipmentsRequestObject) (oapi.ListShipmentsResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.ListShipments401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	list, err := s.cost.Shipments(ctx, p, deref(req.Params.PurchaseOrderId))
	if err != nil {
		if status, pr := costError(err); status == http.StatusForbidden {
			return oapi.ListShipments403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(pr)}, nil
		}
		return nil, err
	}
	out := make(oapi.ListShipments200JSONResponse, 0, len(list))
	for _, v := range list {
		out = append(out, toShipment(v))
	}
	return out, nil
}

func (s *Server) GetShipment(ctx context.Context, req oapi.GetShipmentRequestObject) (oapi.GetShipmentResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.GetShipment401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	v, err := s.cost.Shipment(ctx, p, req.ShipmentId)
	if err == nil {
		return oapi.GetShipment200JSONResponse(toShipment(v)), nil
	}
	switch status, pr := costError(err); status {
	case http.StatusForbidden:
		return oapi.GetShipment403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusNotFound:
		return oapi.GetShipment404ApplicationProblemPlusJSONResponse{NotFoundApplicationProblemPlusJSONResponse: oapi.NotFoundApplicationProblemPlusJSONResponse(pr)}, nil
	}
	return nil, err
}

func (s *Server) AddShipmentCharge(ctx context.Context, req oapi.AddShipmentChargeRequestObject) (oapi.AddShipmentChargeResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.AddShipmentCharge401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	b := req.Body
	var v costapp.ShipmentView
	amount, err := domain.ParseMoney(b.Amount)
	if err != nil {
		err = domain.ValidationError{Field: "amount", Message: "Enter the amount, e.g. 650.00."}
	} else {
		v, err = s.cost.AddCharge(ctx, p, req.ShipmentId, domain.NewCharge{
			Type: domain.ChargeType(b.Type), Amount: amount, Currency: domain.Currency(b.Currency),
			InvoiceRef: deref(b.InvoiceRef), LineID: deref(b.LineId),
		})
	}
	if err == nil {
		return oapi.AddShipmentCharge201JSONResponse(toShipment(v)), nil
	}
	switch status, pr := costError(err); status {
	case http.StatusForbidden:
		return oapi.AddShipmentCharge403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusNotFound:
		return oapi.AddShipmentCharge404ApplicationProblemPlusJSONResponse{NotFoundApplicationProblemPlusJSONResponse: oapi.NotFoundApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusConflict:
		return oapi.AddShipmentCharge409ApplicationProblemPlusJSONResponse{ConflictApplicationProblemPlusJSONResponse: oapi.ConflictApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusUnprocessableEntity:
		return oapi.AddShipmentCharge422ApplicationProblemPlusJSONResponse{ValidationFailedApplicationProblemPlusJSONResponse: oapi.ValidationFailedApplicationProblemPlusJSONResponse(pr)}, nil
	}
	return nil, err
}

func (s *Server) SetAllocationMethod(ctx context.Context, req oapi.SetAllocationMethodRequestObject) (oapi.SetAllocationMethodResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.SetAllocationMethod401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	v, err := s.cost.SetMethod(ctx, p, req.ShipmentId, domain.Method(req.Body.Method))
	if err == nil {
		return oapi.SetAllocationMethod200JSONResponse(toShipment(v)), nil
	}
	switch status, pr := costError(err); status {
	case http.StatusForbidden:
		return oapi.SetAllocationMethod403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusNotFound:
		return oapi.SetAllocationMethod404ApplicationProblemPlusJSONResponse{NotFoundApplicationProblemPlusJSONResponse: oapi.NotFoundApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusConflict:
		return oapi.SetAllocationMethod409ApplicationProblemPlusJSONResponse{ConflictApplicationProblemPlusJSONResponse: oapi.ConflictApplicationProblemPlusJSONResponse(pr)}, nil
	}
	return nil, err
}

func (s *Server) CompleteShipmentCosts(ctx context.Context, req oapi.CompleteShipmentCostsRequestObject) (oapi.CompleteShipmentCostsResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.CompleteShipmentCosts401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	var settlement *domain.Settlement
	if b := req.Body.Settlement; b != nil {
		settlement = &domain.Settlement{Date: b.Date.Format(time.DateOnly), Rate: b.Rate}
	}
	v, err := s.cost.Complete(ctx, p, req.ShipmentId, settlement)
	if err == nil {
		return oapi.CompleteShipmentCosts200JSONResponse(toShipment(v)), nil
	}
	switch status, pr := costError(err); status {
	case http.StatusForbidden:
		return oapi.CompleteShipmentCosts403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusNotFound:
		return oapi.CompleteShipmentCosts404ApplicationProblemPlusJSONResponse{NotFoundApplicationProblemPlusJSONResponse: oapi.NotFoundApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusConflict:
		return oapi.CompleteShipmentCosts409ApplicationProblemPlusJSONResponse{ConflictApplicationProblemPlusJSONResponse: oapi.ConflictApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusUnprocessableEntity:
		return oapi.CompleteShipmentCosts422ApplicationProblemPlusJSONResponse{ValidationFailedApplicationProblemPlusJSONResponse: oapi.ValidationFailedApplicationProblemPlusJSONResponse(pr)}, nil
	}
	return nil, err
}

// ---------- goods receipt (UC-CA-13) ----------

func (s *Server) ListReceivingShipments(ctx context.Context, _ oapi.ListReceivingShipmentsRequestObject) (oapi.ListReceivingShipmentsResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.ListReceivingShipments401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	list, err := s.cost.ReceivingShipments(ctx, p)
	if err != nil {
		if status, pr := costError(err); status == http.StatusForbidden {
			return oapi.ListReceivingShipments403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(pr)}, nil
		}
		return nil, err
	}
	out := make(oapi.ListReceivingShipments200JSONResponse, 0, len(list))
	for _, v := range list {
		out = append(out, toReceivingShipment(v))
	}
	return out, nil
}

func (s *Server) RecordGoodsReceipt(ctx context.Context, req oapi.RecordGoodsReceiptRequestObject) (oapi.RecordGoodsReceiptResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.RecordGoodsReceipt401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	lines := make([]domain.NewReceiptLine, 0, len(req.Body.Lines))
	for _, l := range req.Body.Lines {
		lines = append(lines, domain.NewReceiptLine{
			ShipmentLineID: l.ShipmentLineId, Received: l.Received, Damaged: deref(l.Damaged), Rejected: deref(l.Rejected),
			Reason: deref(l.Reason), Note: deref(l.Note), OverageConfirmed: deref(l.OverageConfirmed), ReturnedToSupplier: deref(l.ReturnedToSupplier),
		})
	}
	v, err := s.cost.RecordReceipt(ctx, p, req.ShipmentId, lines)
	if err == nil {
		return oapi.RecordGoodsReceipt201JSONResponse(toReceivingShipment(v)), nil
	}
	switch status, pr := costError(err); status {
	case http.StatusForbidden:
		return oapi.RecordGoodsReceipt403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusNotFound:
		return oapi.RecordGoodsReceipt404ApplicationProblemPlusJSONResponse{NotFoundApplicationProblemPlusJSONResponse: oapi.NotFoundApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusConflict:
		return oapi.RecordGoodsReceipt409ApplicationProblemPlusJSONResponse{ConflictApplicationProblemPlusJSONResponse: oapi.ConflictApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusUnprocessableEntity:
		return oapi.RecordGoodsReceipt422ApplicationProblemPlusJSONResponse{ValidationFailedApplicationProblemPlusJSONResponse: oapi.ValidationFailedApplicationProblemPlusJSONResponse(pr)}, nil
	}
	return nil, err
}

// ---------- mapping ----------

func date(s string) openapi_types.Date {
	t, _ := time.Parse(time.DateOnly, s)
	return openapi_types.Date{Time: t}
}

func toSupplier(x domain.Supplier) oapi.Supplier {
	return oapi.Supplier{Id: x.ID, Name: x.Name, Country: x.Country, Currency: oapi.CurrencyCode(x.Currency), PaymentTerms: x.PaymentTerms}
}

func toPurchaseOrder(po domain.PurchaseOrder) oapi.PurchaseOrder {
	out := oapi.PurchaseOrder{
		Id: po.ID, Number: po.Number, SupplierId: po.SupplierID, OrderDate: date(po.OrderDate), Currency: oapi.CurrencyCode(po.Currency),
		ProvisionalRate: optional(po.ProvisionalRate), Status: oapi.PurchaseOrderStatus(po.Status), Lines: []oapi.PurchaseOrderLine{},
	}
	if po.ExpectedDelivery != "" {
		d := date(po.ExpectedDelivery)
		out.ExpectedDelivery = &d
	}
	for _, l := range po.Lines {
		out.Lines = append(out.Lines, oapi.PurchaseOrderLine{Id: l.ID, ItemId: l.ItemID, Quantity: l.Quantity, UnitPrice: l.UnitPrice.String()})
	}
	return out
}

func toShipment(v costapp.ShipmentView) oapi.Shipment {
	sh := v.Shipment
	out := oapi.Shipment{
		Id: sh.ID, PurchaseOrderId: sh.PurchaseOrderID, Carrier: sh.Carrier, Reference: sh.Reference, ExpectedArrival: date(sh.ExpectedArrival),
		AllocationMethod: oapi.AllocationMethod(sh.Method), CostingStatus: oapi.CostingStatus(v.Status), ChargesComplete: sh.ChargesComplete,
		Lines: []oapi.ShipmentLine{}, Charges: []oapi.ShipmentCharge{}, RecoverableTax: []oapi.RecoverableTax{}, MissingForFinal: []oapi.ShipmentMissingForFinal{},
		LandedCost: oapi.LandedCost{Value: toLineCosts(v.LandedCost[domain.ByValue]), Weight: toLineCosts(v.LandedCost[domain.ByWeight])},
	}
	if sh.Settlement != nil {
		out.Settlement = &oapi.Settlement{Date: date(sh.Settlement.Date), Rate: sh.Settlement.Rate}
	}
	for _, l := range sh.Lines {
		out.Lines = append(out.Lines, oapi.ShipmentLine{Id: l.ID, PurchaseOrderLineId: l.OrderLineID, QuantityShipped: l.QuantityShipped})
	}
	for _, c := range sh.Charges {
		out.Charges = append(out.Charges, oapi.ShipmentCharge{
			Id: c.ID, Type: oapi.ChargeType(c.Type), Amount: c.Amount.String(), Currency: oapi.CurrencyCode(c.Currency),
			InvoiceRef: c.InvoiceRef, LineId: optional(c.LineID),
		})
	}
	for _, t := range sh.RecoverableTaxes {
		out.RecoverableTax = append(out.RecoverableTax, oapi.RecoverableTax{Id: t.ID, Label: t.Label, Amount: t.Amount.String()})
	}
	out.Receipt = toReceipt(sh.Receipt)
	for _, m := range v.Missing {
		out.MissingForFinal = append(out.MissingForFinal, oapi.ShipmentMissingForFinal(m))
	}
	return out
}

func toLineCosts(lines []domain.LineCost) []oapi.LandedCostLine {
	out := make([]oapi.LandedCostLine, 0, len(lines))
	for _, l := range lines {
		charges := make(map[string]oapi.Money, len(l.Charges))
		for id, c := range l.Charges {
			charges[id] = c.String()
		}
		out = append(out, oapi.LandedCostLine{
			LineId: l.LineID, PurchaseValueCad: l.PurchaseValue.String(), Charges: charges, Total: l.Total.String(),
			PerOrderedUnit: l.PerOrderedUnit, PerUsableUnit: optional(l.PerUsableUnit),
		})
	}
	return out
}

func toReceipt(r *domain.Receipt) *oapi.GoodsReceipt {
	if r == nil {
		return nil
	}
	rec := oapi.GoodsReceipt{ReceivedAt: r.ReceivedAt, ReceivedBy: r.ReceivedBy, Discrepancy: optional(r.Discrepancy), Lines: []oapi.ReceiptLine{}}
	for _, l := range r.Lines {
		rec.Lines = append(rec.Lines, oapi.ReceiptLine{ShipmentLineId: l.ShipmentLineID, Received: l.Received, Damaged: l.Damaged, Rejected: l.Rejected, Reason: optional(l.Reason)})
	}
	return &rec
}

func toReceivingShipment(v costapp.ReceivingView) oapi.ReceivingShipment {
	out := oapi.ReceivingShipment{
		Id: v.ID, Reference: v.Reference, Carrier: v.Carrier, PurchaseOrderId: v.PurchaseOrderID, PurchaseOrderNumber: v.PurchaseOrderNumber,
		SupplierName: v.SupplierName, ExpectedArrival: date(v.ExpectedArrival), Lines: []oapi.ReceivingLine{}, Receipt: toReceipt(v.Receipt),
	}
	for _, l := range v.Lines {
		out.Lines = append(out.Lines, oapi.ReceivingLine{Id: l.ID, ItemName: l.ItemName, Unit: l.Unit, QuantityShipped: l.QuantityShipped})
	}
	return out
}
