package storage

import (
	"context"
	"database/sql"
	"fmt"
	"testing"
	"time"

	"github.com/agent-observatory/agent-observatory-go/internal/model"
)

func TestThreadEdgesAndInsightsUseUIDAgentThreadIdentity(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = store.Close() }()
	timestamp := "2026-12-04T00:00:00.000000Z"
	err = store.WithWriterTx(ctx, func(tx *sql.Tx) error {
		for _, uid := range []int64{0, 1001} {
			username := fmt.Sprintf("user-%d", uid)
			for _, agent := range []string{"codex", "claude"} {
				scope := fmt.Sprintf("%d-%s", uid, agent)
				for _, thread := range []string{"parent", "child"} {
					sessionID := scope + "-" + thread
					if err := store.UpsertSessionTx(ctx, tx, model.AgentSession{ID: sessionID, SourceIdentity: sessionID, Agent: agent, ThreadID: thread, SourceUID: &uid, SourceUser: &username, CreatedAt: timestamp, UpdatedAt: timestamp}); err != nil {
						return err
					}
				}
				if err := store.UpsertLocalDataSourceTx(ctx, tx, model.LocalDataSource{ID: scope, SourceIdentity: scope, Agent: agent, SourceKind: "rollout", SourcePath: "/" + scope, SourceUID: &uid, SourceUser: &username, SourceFormat: "jsonl", CreatedAt: timestamp, UpdatedAt: timestamp}); err != nil {
					return err
				}
				if err := store.UpsertThreadEdgeTx(ctx, tx, model.ThreadEdge{ID: "edge-" + scope, SourceID: scope, ParentThreadID: "parent", ChildThreadID: "child", Status: "observed", CreatedAt: timestamp}); err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	graph, err := store.GetInsightsAgents(ctx, model.InsightFilters{Since: time.Date(2026, 12, 3, 0, 0, 0, 0, time.UTC), Until: time.Date(2026, 12, 5, 0, 0, 0, 0, time.UTC)})
	if err != nil || len(graph.Edges) != 4 || len(graph.Nodes) != 8 {
		t.Fatalf("graph=%+v err=%v", graph, err)
	}
	byID := make(map[string]model.AgentNode)
	for _, node := range graph.Nodes {
		if node.ID == "" || node.SourceUID == nil || node.Agent == nil || node.SessionID == nil {
			t.Fatalf("unidentified node: %+v", node)
		}
		if _, exists := byID[node.ID]; exists {
			t.Fatalf("duplicate composite node ID: %s", node.ID)
		}
		byID[node.ID] = node
		expectedSession := fmt.Sprintf("%d-%s-%s", *node.SourceUID, *node.Agent, node.ThreadID)
		if *node.SessionID != expectedSession {
			t.Fatalf("cross-account/agent node: %+v expected %s", node, expectedSession)
		}
	}
	for _, edge := range graph.Edges {
		parent, parentFound := byID[edge.SourceNodeID]
		child, childFound := byID[edge.TargetNodeID]
		if !parentFound || !childFound || *parent.SourceUID != *child.SourceUID || *parent.Agent != *child.Agent {
			t.Fatalf("cross-scope edge: %+v", edge)
		}
	}
}
