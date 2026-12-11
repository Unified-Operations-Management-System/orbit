package simrunner

import (
	"encoding/json"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/simdomain"
)

// EstimateOutputBytes is the pre-flight size budget: it lives with the
// Runner (not simdomain) because it budgets against the Runner's output
// cap (MaxOutputBytes) before a run is launched. It is a pure function
// of the domain schematic/scenario; keep the formula in sync with what
// the CLI can actually emit or the capped buffer stays the only guard.

// estimateOutputBytes returns a conservative upper bound, in bytes, on
// the NDJSON output of one run, using the schematic and the normalized
// scenario (defaults applied). Runs whose estimate exceeds
// maxOutputBytes are rejected with 413 before the CLI is invoked; the
// capped stdout buffer in execute remains the hard backstop.
//
// Formula:
//
//	estimate = horizonDays * (snapshotUpperBound + perDayEventUpperBound)
//
// snapshotUpperBound is one day_snapshot line: a fixed envelope allowance
// plus per-entry allowances for every buffer, resource, and job that can
// appear. Buffers are counted generously (explicit buffer parts plus the
// synthesized in/out buffers each processor and connection can create);
// resources are one per processor block; jobs are bounded by the entity
// counts (processors, connections, orders, blocks).
//
// perDayEventUpperBound counts events per day at 256 bytes each
// (generous versus typical ~110-byte lines):
//   - sources: ceil(quantityPerCycle / intervalTicks) units/day (the
//     compiler maps intervalTicks to days). Each unit can emit a
//     job_created plus stock changes, so units are counted, not cycles.
//   - orders: ceil(orderQuantityTotal / horizonDays) units/day inflow,
//     plus two amortized order lifecycle events per order.
//   - processors: processing takes at least one day, so at most one
//     start and one completion per block per day, plus one interrupt
//     of slack (3 per processor block per day).
//   - transports: each inflow unit can cross each connection once per
//     day (job_moved), and each arrival can emit a stock_changed.
//   - sinks: quantityPerCycle units/day consumed, counted as stock
//     events, plus one stock_out allowance per sink block per day.
//   - stock changes: at most 2 per buffer per day plus per-unit touches
//     from inflow, processors, sinks, and transports; buffer turnover
//     is amortized as ceil((capacity + initialStock) / horizonDays)
//     units/day, so a huge capacity over a short horizon is expensive.
//   - resource events: failure/repair slack of 2 per processor block
//     per day plus one shift allowance per calendar window.
//   - the trailing run_summary record (U8): one flat allowance plus
//     one entry per product/resource (<= processor blocks each) and
//     per upper-bound buffer, at the same 256 bytes each.
//
// The block capacityPerMinute daily gate is intentionally not used to
// cap these terms (the estimate stays a pure upper bound on the
// configured quantities). All arithmetic saturates at a huge cap so
// absurd-but-valid integers yield a 413 instead of overflowing.
func EstimateOutputBytes(model simdomain.Schematic, scen simdomain.Scenario) int64 {
	const bytesPerEvent = int64(256)

	horizon := scen.HorizonDays
	if horizon <= 0 {
		horizon = simdomain.DefaultScenario().HorizonDays
	}

	type estimateSourcePart struct {
		Item             string `json:"item"`
		QuantityPerCycle int64  `json:"quantityPerCycle"`
		IntervalTicks    int64  `json:"intervalTicks"`
	}
	type estimateBufferPart struct {
		Item         string `json:"item"`
		Capacity     int64  `json:"capacity"`
		InitialStock int64  `json:"initialStock"`
	}
	type estimateSinkPart struct {
		Item             string `json:"item"`
		QuantityPerCycle int64  `json:"quantityPerCycle"`
	}
	type estimateProcessorPart struct {
		InputItem  string `json:"inputItem"`
		OutputItem string `json:"outputItem"`
	}

	var enabledBlocks, processorBlocks, explicitBuffers, sinkBlocks int64
	var sourceUnitsPerDay, sinkUnitsPerDay int64
	var bufferCapacityTotal, initialStockTotal int64
	maxIDBytes, maxItemBytes := 0, 0
	for _, item := range model.Blocks {
		if len(item.ID) > maxIDBytes {
			maxIDBytes = len(item.ID)
		}
	}
	for _, item := range model.Blocks {
		if !item.Config.Enabled {
			continue
		}
		enabledBlocks++
		for _, rawPart := range item.Config.Parts {
			var header struct {
				Type string `json:"type"`
			}
			if err := json.Unmarshal(rawPart, &header); err != nil {
				continue
			}
			switch header.Type {
			case "source":
				var part estimateSourcePart
				if err := json.Unmarshal(rawPart, &part); err != nil {
					continue
				}
				interval := part.IntervalTicks
				if interval <= 0 {
					interval = 1
				}
				sourceUnitsPerDay = addSaturating(sourceUnitsPerDay,
					ceilDivSaturating(nonNegative(part.QuantityPerCycle), interval))
				if len(part.Item) > maxItemBytes {
					maxItemBytes = len(part.Item)
				}
			case "processor":
				processorBlocks = addSaturating(processorBlocks, 1)
				// Snapshot/stock lines echo input and output item names
				// per block per day; a long intermediate item name is
				// emitted on every day's snapshot, so it must feed the
				// per-entry item allowance like source/buffer/sink do.
				var part estimateProcessorPart
				if err := json.Unmarshal(rawPart, &part); err == nil {
					if len(part.InputItem) > maxItemBytes {
						maxItemBytes = len(part.InputItem)
					}
					if len(part.OutputItem) > maxItemBytes {
						maxItemBytes = len(part.OutputItem)
					}
				}
			case "buffer":
				var part estimateBufferPart
				if err := json.Unmarshal(rawPart, &part); err != nil {
					continue
				}
				explicitBuffers = addSaturating(explicitBuffers, 1)
				bufferCapacityTotal = addSaturating(bufferCapacityTotal, nonNegative(part.Capacity))
				initialStockTotal = addSaturating(initialStockTotal, nonNegative(part.InitialStock))
				if len(part.Item) > maxItemBytes {
					maxItemBytes = len(part.Item)
				}
			case "sink":
				var part estimateSinkPart
				if err := json.Unmarshal(rawPart, &part); err != nil {
					continue
				}
				sinkBlocks = addSaturating(sinkBlocks, 1)
				sinkUnitsPerDay = addSaturating(sinkUnitsPerDay, nonNegative(part.QuantityPerCycle))
				if len(part.Item) > maxItemBytes {
					maxItemBytes = len(part.Item)
				}
			}
		}
	}

	var orderUnitsTotal int64
	for _, order := range scen.Orders {
		orderUnitsTotal = addSaturating(orderUnitsTotal, nonNegative(order.Quantity))
		// Order lifecycle events echo the order id and item name.
		if len(order.ID) > maxIDBytes {
			maxIDBytes = len(order.ID)
		}
		if len(order.Item) > maxItemBytes {
			maxItemBytes = len(order.Item)
		}
	}
	var calendarWindows int64
	for _, calendar := range scen.Calendars {
		calendarWindows = addSaturating(calendarWindows, int64(len(calendar.Windows)))
	}

	orderUnitsPerDay := ceilDivSaturating(orderUnitsTotal, horizon)
	bufferTurnoverPerDay := ceilDivSaturating(
		addSaturating(bufferCapacityTotal, initialStockTotal), horizon)
	inflowPerDay := addSaturating(addSaturating(sourceUnitsPerDay, orderUnitsPerDay),
		bufferTurnoverPerDay)

	connections := int64(len(model.Connections))
	buffersUpper := explicitBuffers
	buffersUpper = addSaturating(buffersUpper, mulSaturating(2, processorBlocks))
	buffersUpper = addSaturating(buffersUpper, mulSaturating(2, connections))
	buffersUpper = addSaturating(buffersUpper, enabledBlocks)
	jobsUpper := processorBlocks
	jobsUpper = addSaturating(jobsUpper, connections)
	jobsUpper = addSaturating(jobsUpper, int64(len(scen.Orders)))
	jobsUpper = addSaturating(jobsUpper, enabledBlocks)

	bufferEntryBytes := int64(96 + maxIDBytes + maxItemBytes)
	resourceEntryBytes := int64(96 + maxIDBytes)
	jobEntryBytes := int64(128 + 2*maxIDBytes + maxItemBytes)
	snapshotBytes := int64(96)
	snapshotBytes = addSaturating(snapshotBytes, mulSaturating(buffersUpper, bufferEntryBytes))
	snapshotBytes = addSaturating(snapshotBytes, mulSaturating(processorBlocks, resourceEntryBytes))
	snapshotBytes = addSaturating(snapshotBytes, mulSaturating(jobsUpper, jobEntryBytes))

	transportEvents := mulSaturating(inflowPerDay, connections)
	stockEvents := mulSaturating(2, buffersUpper)
	stockEvents = addSaturating(stockEvents, inflowPerDay)
	stockEvents = addSaturating(stockEvents, mulSaturating(2, processorBlocks))
	stockEvents = addSaturating(stockEvents, sinkUnitsPerDay)
	stockEvents = addSaturating(stockEvents, transportEvents)

	eventsPerDay := sourceUnitsPerDay
	eventsPerDay = addSaturating(eventsPerDay, mulSaturating(2, ceilDivSaturating(int64(len(scen.Orders)), horizon)))
	eventsPerDay = addSaturating(eventsPerDay, mulSaturating(3, processorBlocks))
	eventsPerDay = addSaturating(eventsPerDay, transportEvents)
	eventsPerDay = addSaturating(eventsPerDay, stockEvents)
	eventsPerDay = addSaturating(eventsPerDay, sinkBlocks)
	eventsPerDay = addSaturating(eventsPerDay, mulSaturating(2, processorBlocks))
	eventsPerDay = addSaturating(eventsPerDay, calendarWindows)

	perDayBytes := addSaturating(snapshotBytes, mulSaturating(eventsPerDay, bytesPerEvent))

	summaryEntries := mulSaturating(2, processorBlocks)
	summaryEntries = addSaturating(summaryEntries, buffersUpper)
	summaryBytes := addSaturating(int64(1024), mulSaturating(summaryEntries, bytesPerEvent))

	return addSaturating(mulSaturating(horizon, perDayBytes), summaryBytes)
}

func nonNegative(value int64) int64 {
	if value < 0 {
		return 0
	}
	return value
}

func ceilDivSaturating(quantity, divisor int64) int64 {
	if quantity <= 0 {
		return 0
	}
	if divisor <= 0 {
		divisor = 1
	}
	return (quantity-1)/divisor + 1
}

func addSaturating(a, b int64) int64 {
	const estimateCap = int64(1) << 62
	if a >= estimateCap || b >= estimateCap || a > estimateCap-b {
		return estimateCap
	}
	return a + b
}

func mulSaturating(a, b int64) int64 {
	const estimateCap = int64(1) << 62
	if a <= 0 || b <= 0 {
		return 0
	}
	if a > estimateCap/b {
		return estimateCap
	}
	return a * b
}
