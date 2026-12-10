package server

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/cost/domain"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oapi"
)

// UC-CA-12 steps 1–3: record a shipment for an open purchase order.

func (s *Server) RecordShipment(ctx context.Context, req oapi.RecordShipmentRequestObject) (oapi.RecordShipmentResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.RecordShipment401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	b := req.Body
	in := domain.NewShipment{Carrier: b.Carrier, Reference: b.Reference, ExpectedArrival: b.ExpectedArrival.Format(time.DateOnly)}
	if b.Lines != nil {
		for _, l := range *b.Lines {
			in.Lines = append(in.Lines, domain.NewShipmentLine{OrderLineID: l.PurchaseOrderLineId, Quantity: l.Quantity})
		}
	}
	v, err := s.cost.RecordShipment(ctx, p, b.PurchaseOrderId, in)
	if err == nil {
		return oapi.RecordShipment201JSONResponse(toShipment(v)), nil
	}
	if errors.Is(err, domain.ErrOrderNotOpen) || errors.Is(err, domain.ErrFullyShipped) {
		return oapi.RecordShipment409ApplicationProblemPlusJSONResponse{ConflictApplicationProblemPlusJSONResponse: oapi.ConflictApplicationProblemPlusJSONResponse(problem(http.StatusConflict, err))}, nil
	}
	switch status, pr := costError(err); status {
	case http.StatusForbidden:
		return oapi.RecordShipment403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusUnprocessableEntity:
		return oapi.RecordShipment422ApplicationProblemPlusJSONResponse{ValidationFailedApplicationProblemPlusJSONResponse: oapi.ValidationFailedApplicationProblemPlusJSONResponse(pr)}, nil
	}
	return nil, err
}
