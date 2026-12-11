package simdomain

import (
	"encoding/json"
	"fmt"
	"sort"
)

type simulationEvent struct {
	Sequence int64  `json:"seq"`
	Time     int64  `json:"time"`
	Type     string `json:"type"`
	Payload  any    `json:"payload"`
}

// GenerateDemoEvents synthesizes a deterministic demo event cycle from a
// schematic. It is a DEMO-ONLY fallback: the HTTP layer calls it only
// when the simulator CLI emits an empty stream, and labels the result
// source=demo. It must not become production behavior (in particular
// when this package is imported into Orbit services/api); it is kept
// isolated here so it can be dropped or moved to fixtures later.
// Do not change its output casually: handler tests pin its shape.
func GenerateDemoEvents(model Schematic) ([]json.RawMessage, error) {
	blocks := make([]Block, 0, len(model.Blocks))
	for _, item := range model.Blocks {
		if item.Config.Enabled {
			blocks = append(blocks, item)
		}
	}
	sort.Slice(blocks, func(i, j int) bool {
		if blocks[i].Position.Row != blocks[j].Position.Row {
			return blocks[i].Position.Row < blocks[j].Position.Row
		}
		if blocks[i].Position.Column != blocks[j].Position.Column {
			return blocks[i].Position.Column < blocks[j].Position.Column
		}
		return blocks[i].ID < blocks[j].ID
	})

	resources := make([]string, 0, len(blocks))
	for _, item := range blocks {
		resources = append(resources, item.Name)
	}
	if len(resources) == 0 {
		resources = []string{"Cutter", "Assembler", "Packer"}
	} else if len(resources) > 3 {
		resources = resources[:3]
	}

	resourceBlocks := make([]Block, 0, len(resources))
	if len(blocks) > 0 {
		limit := len(blocks)
		if limit > 3 {
			limit = 3
		}
		resourceBlocks = append(resourceBlocks, blocks[:limit]...)
	}

	product := "widget"
	var quantity int64 = 3
	for _, item := range blocks {
		found := false
		for _, rawPart := range item.Config.Parts {
			var header struct {
				Type string `json:"type"`
			}
			if err := json.Unmarshal(rawPart, &header); err != nil || header.Type != "source" {
				continue
			}
			var source struct {
				Item             string `json:"item"`
				QuantityPerCycle int64  `json:"quantityPerCycle"`
			}
			if err := json.Unmarshal(rawPart, &source); err != nil {
				continue
			}
			if source.Item == "" || source.QuantityPerCycle <= 0 {
				continue
			}
			product = source.Item
			quantity = source.QuantityPerCycle
			found = true
			break
		}
		if found {
			break
		}
	}

	durations := make([]int64, len(resourceBlocks))
	for index, item := range resourceBlocks {
		durations[index] = 5
		for _, rawPart := range item.Config.Parts {
			var header struct {
				Type string `json:"type"`
			}
			if err := json.Unmarshal(rawPart, &header); err != nil || header.Type != "processor" {
				continue
			}
			var processor struct {
				ProcessingTicks int64 `json:"processingTicks"`
			}
			if err := json.Unmarshal(rawPart, &processor); err != nil {
				continue
			}
			if processor.ProcessingTicks > 0 {
				durations[index] = processor.ProcessingTicks
			}
			break
		}
	}

	travelFor := func(fromID, toID string) int64 {
		for _, conn := range model.Connections {
			if (conn.From == fromID && conn.To == toID) ||
				(conn.From == toID && conn.To == fromID) {
				if conn.DelayTicks <= 0 {
					return 1
				}
				return conn.DelayTicks
			}
		}
		return 2
	}

	type bufferInfo struct {
		buffer string
		item   string
	}
	var buffers []bufferInfo
	for _, item := range blocks {
		for _, rawPart := range item.Config.Parts {
			var header struct {
				Type string `json:"type"`
			}
			if err := json.Unmarshal(rawPart, &header); err != nil || header.Type != "buffer" {
				continue
			}
			var buf struct {
				Item string `json:"item"`
			}
			if err := json.Unmarshal(rawPart, &buf); err != nil || buf.Item == "" {
				continue
			}
			buffers = append(buffers, bufferInfo{buffer: item.Name, item: buf.Item})
			break
		}
	}
	initialBuffer, initialItem := "raw-materials", "metal-blank"
	finalBuffer, finalItem := "finished-goods", "widget"
	if len(buffers) > 0 {
		initialBuffer, initialItem = buffers[0].buffer, buffers[0].item
		finalBuffer, finalItem = buffers[len(buffers)-1].buffer, buffers[len(buffers)-1].item
	}

	records := make([]simulationEvent, 0, 5+len(resources)*3)
	appendEvent := func(eventTime int64, eventType string, payload any) {
		records = append(records, simulationEvent{
			Sequence: int64(len(records)),
			Time:     eventTime,
			Type:     eventType,
			Payload:  payload,
		})
	}

	appendEvent(0, "order_released", map[string]any{
		"order": "order-001", "product": product, "quantity": quantity,
	})
	appendEvent(0, "job_created", map[string]any{
		"job": "job-001", "order": "order-001", "quantity": quantity,
	})
	appendEvent(0, "stock_changed", map[string]any{
		"buffer": initialBuffer, "item": initialItem, "delta": -quantity, "level": 7,
	})

	currentTime := int64(2)
	for index, resource := range resources {
		var duration int64 = 5
		if index < len(durations) {
			duration = durations[index]
		}
		step := fmt.Sprintf("Process %d", index+1)
		startTime := currentTime
		finishTime := startTime + duration
		appendEvent(startTime, "step_started", map[string]any{
			"job": "job-001", "step": step, "resource": resource,
		})
		appendEvent(finishTime, "step_finished", map[string]any{
			"job": "job-001", "step": step, "resource": resource, "good": quantity, "scrap": 0,
		})
		if index+1 < len(resources) {
			moveTime := finishTime + 1
			appendEvent(moveTime, "job_moved", map[string]any{
				"job": "job-001", "from": resource, "to": resources[index+1],
			})
			var travel int64 = 2
			if index+1 < len(resourceBlocks) && index < len(resourceBlocks) {
				travel = travelFor(resourceBlocks[index].ID, resourceBlocks[index+1].ID)
			}
			currentTime = moveTime + travel
		} else {
			currentTime = finishTime
		}
	}

	endTime := currentTime
	appendEvent(endTime+1, "stock_changed", map[string]any{
		"buffer": finalBuffer, "item": finalItem, "delta": quantity, "level": quantity,
	})
	appendEvent(endTime+2, "order_completed", map[string]any{
		"order": "order-001", "quantity": quantity, "late": false,
	})

	events := make([]json.RawMessage, 0, len(records))
	for _, record := range records {
		encoded, err := json.Marshal(record)
		if err != nil {
			return nil, fmt.Errorf("encode demo event: %w", err)
		}
		events = append(events, encoded)
	}
	return events, nil
}
