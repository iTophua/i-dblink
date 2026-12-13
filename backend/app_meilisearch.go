package backend

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"idblink/backend/api"
)

// ==================== Meilisearch ====================

func (a *App) MeiliListIndices(connectionID string) ([]api.MeiliIndexInfo, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return nil, err
	}
	respBytes, err := callHandler(a.handler.MeiliListIndices, map[string]any{
		"connection_id": connectionID,
	})
	if err != nil {
		return nil, err
	}
	var resp []api.MeiliIndexInfo
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return nil, err
	}
	if resp == nil {
		resp = []api.MeiliIndexInfo{}
	}
	return resp, nil
}

func (a *App) MeiliCreateIndex(connectionID, uid, primaryKey string) error {
	if err := a.ensureConnected(connectionID); err != nil {
		return err
	}
	_, err := callHandler(a.handler.MeiliCreateIndex, api.MeiliCreateIndexRequest{
		ConnectionID: connectionID,
		UID:          uid,
		PrimaryKey:   primaryKey,
	})
	return err
}

func (a *App) MeiliDeleteIndex(connectionID, uid string) error {
	if err := a.ensureConnected(connectionID); err != nil {
		return err
	}
	_, err := callHandler(a.handler.MeiliDeleteIndex, api.MeiliDeleteIndexRequest{
		ConnectionID: connectionID,
		UID:          uid,
	})
	return err
}

func (a *App) MeiliSearch(req api.MeiliSearchRequest) (*api.MeiliSearchResponse, error) {
	return a.MeiliSearchCtx(context.Background(), req)
}

func (a *App) MeiliSearchCtx(ctx context.Context, req api.MeiliSearchRequest) (*api.MeiliSearchResponse, error) {
	if err := a.ensureConnected(req.ConnectionID); err != nil {
		return nil, err
	}
	respBytes, err := callHandlerCtx(ctx, a.handler.MeiliSearch, req)
	if err != nil {
		return nil, err
	}
	var resp api.MeiliSearchResponse
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return nil, err
	}
	if resp.Error != "" {
		return nil, fmt.Errorf("%s", resp.Error)
	}
	if resp.Hits == nil {
		resp.Hits = []api.MeiliHit{}
	}
	if resp.Columns == nil {
		resp.Columns = []string{}
	}
	return &resp, nil
}

func (a *App) MeiliPutDocuments(connectionID, index, documentsJSON, primaryKey string) error {
	if err := a.ensureConnected(connectionID); err != nil {
		return err
	}
	_, err := callHandler(a.handler.MeiliPutDocuments, api.MeiliPutDocumentsRequest{
		ConnectionID:  connectionID,
		Index:         index,
		DocumentsJSON: documentsJSON,
		PrimaryKey:    primaryKey,
	})
	return err
}

func (a *App) MeiliDeleteDocument(connectionID, index, docID string) error {
	if err := a.ensureConnected(connectionID); err != nil {
		return err
	}
	_, err := callHandler(a.handler.MeiliDeleteDocument, api.MeiliDeleteDocumentRequest{
		ConnectionID: connectionID,
		Index:        index,
		DocID:        docID,
	})
	return err
}

func (a *App) MeiliGetSettings(connectionID, index string) (string, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return "", err
	}
	respBytes, err := callHandler(a.handler.MeiliGetSettings, api.MeiliSettingsRequest{
		ConnectionID: connectionID,
		Index:        index,
	})
	if err != nil {
		return "", err
	}
	var resp struct {
		SettingsJSON string `json:"settings_json"`
		Error        string `json:"error,omitempty"`
	}
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return "", err
	}
	if resp.Error != "" {
		return "", fmt.Errorf("%s", resp.Error)
	}
	return resp.SettingsJSON, nil
}

func (a *App) MeiliUpdateSettings(connectionID, index, settingsJSON string) error {
	if err := a.ensureConnected(connectionID); err != nil {
		return err
	}
	_, err := callHandler(a.handler.MeiliUpdateSettings, api.MeiliSettingsRequest{
		ConnectionID: connectionID,
		Index:        index,
		SettingsJSON: settingsJSON,
	})
	return err
}

func (a *App) MeiliRequest(connectionID, method, path, body string) (*api.MeiliRequestResponse, error) {
	return a.MeiliRequestCtx(context.Background(), connectionID, method, path, body)
}

func (a *App) MeiliRequestCtx(ctx context.Context, connectionID, method, path, body string) (*api.MeiliRequestResponse, error) {
	if err := a.ensureConnected(connectionID); err != nil {
		return nil, err
	}
	start := time.Now()
	respBytes, err := callHandlerCtx(ctx, a.handler.MeiliRequest, api.MeiliRequestPayload{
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
	var resp api.MeiliRequestResponse
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return nil, err
	}
	a.recordOpHistory(connectionID, "", "nosql", detail, time.Since(start).Milliseconds(), 0, resp.StatusCode < 400, "")
	return &resp, nil
}
