package backend

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"idblink/backend/api"
)

// ==================== CouchDB ====================

func (a *App) CouchDBListDatabases(connectionID string) ([]api.CouchDBDatabaseInfo, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return nil, err
	}
	respBytes, err := callHandler(a.handler.CouchDBListDatabases, map[string]any{
		"connection_id": connectionID,
	})
	if err != nil {
		return nil, err
	}
	var resp []api.CouchDBDatabaseInfo
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return nil, err
	}
	if resp == nil {
		resp = []api.CouchDBDatabaseInfo{}
	}
	return resp, nil
}

func (a *App) CouchDBCreateDatabase(connectionID, database string) error {
	if err := a.ensureConnected(connectionID); err != nil {
		return err
	}
	_, err := callHandler(a.handler.CouchDBCreateDatabase, api.CouchDBDatabaseOpRequest{
		ConnectionID: connectionID,
		Database:     database,
	})
	return err
}

func (a *App) CouchDBDeleteDatabase(connectionID, database string) error {
	if err := a.ensureConnected(connectionID); err != nil {
		return err
	}
	_, err := callHandler(a.handler.CouchDBDeleteDatabase, api.CouchDBDatabaseOpRequest{
		ConnectionID: connectionID,
		Database:     database,
	})
	return err
}

func (a *App) CouchDBListDocs(req api.CouchDBListDocsRequest) (*api.CouchDBDocsResponse, error) {
	return a.CouchDBListDocsCtx(context.Background(), req)
}

func (a *App) CouchDBListDocsCtx(ctx context.Context, req api.CouchDBListDocsRequest) (*api.CouchDBDocsResponse, error) {
	if err := a.ensureConnected(req.ConnectionID); err != nil {
		return nil, err
	}
	respBytes, err := callHandlerCtx(ctx, a.handler.CouchDBListDocs, req)
	if err != nil {
		return nil, err
	}
	var resp api.CouchDBDocsResponse
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return nil, err
	}
	if resp.Error != "" {
		return nil, fmt.Errorf("%s", resp.Error)
	}
	if resp.Documents == nil {
		resp.Documents = []api.CouchDBDocument{}
	}
	if resp.Columns == nil {
		resp.Columns = []string{}
	}
	return &resp, nil
}

func (a *App) CouchDBFind(connectionID, database, queryJSON string) (*api.CouchDBDocsResponse, error) {
	return a.CouchDBFindCtx(context.Background(), connectionID, database, queryJSON)
}

func (a *App) CouchDBFindCtx(ctx context.Context, connectionID, database, queryJSON string) (*api.CouchDBDocsResponse, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return nil, err
	}
	respBytes, err := callHandlerCtx(ctx, a.handler.CouchDBFind, api.CouchDBFindRequest{
		ConnectionID: connectionID,
		Database:     database,
		QueryJSON:    queryJSON,
	})
	if err != nil {
		return nil, err
	}
	var resp api.CouchDBDocsResponse
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return nil, err
	}
	if resp.Error != "" {
		return nil, fmt.Errorf("%s", resp.Error)
	}
	if resp.Documents == nil {
		resp.Documents = []api.CouchDBDocument{}
	}
	if resp.Columns == nil {
		resp.Columns = []string{}
	}
	return &resp, nil
}

func (a *App) CouchDBPutDoc(connectionID, database, docID, bodyJSON string) (*api.CouchDBPutDocResponse, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return nil, err
	}
	respBytes, err := callHandler(a.handler.CouchDBPutDoc, api.CouchDBPutDocRequest{
		ConnectionID: connectionID,
		Database:     database,
		DocID:        docID,
		BodyJSON:     bodyJSON,
	})
	if err != nil {
		return nil, err
	}
	var resp api.CouchDBPutDocResponse
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return nil, err
	}
	if resp.Error != "" {
		return nil, fmt.Errorf("%s", resp.Error)
	}
	return &resp, nil
}

func (a *App) CouchDBDeleteDoc(connectionID, database, docID, rev string) error {
	if err := a.ensureConnected(connectionID); err != nil {
		return err
	}
	_, err := callHandler(a.handler.CouchDBDeleteDoc, api.CouchDBDeleteDocRequest{
		ConnectionID: connectionID,
		Database:     database,
		DocID:        docID,
		Rev:          rev,
	})
	return err
}

func (a *App) CouchDBRequest(connectionID, method, path, body string) (*api.CouchDBRequestResponse, error) {
	return a.CouchDBRequestCtx(context.Background(), connectionID, method, path, body)
}

func (a *App) CouchDBRequestCtx(ctx context.Context, connectionID, method, path, body string) (*api.CouchDBRequestResponse, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return nil, err
	}
	start := time.Now()
	respBytes, err := callHandlerCtx(ctx, a.handler.CouchDBRequest, api.CouchDBRequestPayload{
		ConnectionID: connectionID,
		Method:       method,
		Path:         path,
		Body:         body,
	})
	detail := fmt.Sprintf("%s %s", method, path)
	if err != nil {
		a.recordOpHistory(connectionID, "", "nosql", detail, time.Since(start).Milliseconds(), 0, false, err.Error())
		return nil, err
	}
	var resp api.CouchDBRequestResponse
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return nil, err
	}
	a.recordOpHistory(connectionID, "", "nosql", detail, time.Since(start).Milliseconds(), 0, resp.StatusCode < 400, "")
	return &resp, nil
}
