package server

import (
	"context"
	"net/http"

	costapp "github.com/Unified-Operations-Management-System/orbit/services/api/internal/cost/app"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oapi"
)

// UC-CA-61 Analyze Landed Cost. The domain does every calculation; this only maps it.

func (s *Server) GetCostAnalysis(ctx context.Context, req oapi.GetCostAnalysisRequestObject) (oapi.GetCostAnalysisResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.GetCostAnalysis401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	v, err := s.cost.Analysis(ctx, p, req.Params.FinalOnly != nil && *req.Params.FinalOnly)
	if err == nil {
		return oapi.GetCostAnalysis200JSONResponse(toCostAnalysis(v)), nil
	}
	if status, pr := costError(err); status == http.StatusForbidden {
		return oapi.GetCostAnalysis403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(pr)}, nil
	}
	return nil, err
}

func toCostAnalysis(v costapp.AnalysisView) oapi.CostAnalysis {
	out := oapi.CostAnalysis{
		FinalOnly: v.FinalOnly, Shipments: v.Shipments, ProvisionalIncluded: v.ProvisionalIncluded,
		PurchaseValueCad: v.PurchaseValue.String(), LandedCostCad: v.LandedCost.String(),
		Charges: make([]oapi.ChargeTotal, 0, len(v.Charges)), Items: make([]oapi.ItemLandedCost, 0, len(v.Items)),
	}
	for _, c := range v.Charges {
		out.Charges = append(out.Charges, oapi.ChargeTotal{Type: oapi.ChargeType(c.Type), Amount: c.Amount.String()})
	}
	for _, ic := range v.Items {
		item, sup := v.ItemsByID[ic.ItemID], v.SuppliersByID[ic.SupplierID]
		row := oapi.ItemLandedCost{
			ItemId: ic.ItemID, ItemName: item.Name, Unit: item.Unit, SupplierId: ic.SupplierID, SupplierName: sup.Name,
			Shipments: ic.Shipments, Units: ic.Units, QuantityShipped: ic.QuantityShipped,
			PurchaseValueCad: ic.PurchaseValue.String(), LandedCostCad: ic.LandedCost.String(),
			PurchasePerUnit: ic.PurchasePerUnit, LandedPerUnit: optional(ic.LandedPerUnit), UpliftPercent: optional(ic.UpliftPercent),
			AwaitingReceipt: ic.AwaitingReceipt, Provisional: ic.Provisional, History: make([]oapi.ShipmentCostPoint, 0, len(ic.History)),
		}
		for _, h := range ic.History {
			row.History = append(row.History, oapi.ShipmentCostPoint{
				ShipmentId: h.ShipmentID, Reference: h.Reference, ExpectedArrival: date(h.ExpectedArrival),
				CostingStatus: oapi.CostingStatus(h.Status), AwaitingReceipt: h.AwaitingReceipt, Units: h.Units,
				LandedPerUnit: optional(h.PerUnit),
			})
		}
		out.Items = append(out.Items, row)
	}
	return out
}
