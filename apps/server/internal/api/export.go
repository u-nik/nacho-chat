package api

import (
	"context"
	"errors"
	"log/slog"
	"mime"
	"net/http"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/httpx"
	"github.com/u-nik/nacho-chat/apps/server/internal/jsonstream"
	"github.com/u-nik/nacho-chat/apps/server/internal/spaces"
)

func (s *Server) GetAccountExport(ctx context.Context, _ openapi.GetAccountExportRequestObject) (openapi.GetAccountExportResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	export, err := s.spaces.ExportAccount(ctx, who.AccountID)
	if err != nil {
		return nil, err
	}
	return exportResponse{ctx: ctx, export: export}, nil
}

func (s *Server) GetSpaceExport(ctx context.Context, request openapi.GetSpaceExportRequestObject) (openapi.GetSpaceExportResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	export, err := s.spaces.ExportSpace(ctx, who.AccountID, request.SpaceId)
	if err != nil {
		return nil, err
	}
	return exportResponse{ctx: ctx, export: export}, nil
}

// exportWindow is how long one piece of an export may take to go out. The server gives a whole answer a
// minute (WriteTimeout); an export may take longer, as long as it keeps moving.
const exportWindow = time.Minute

// exportResponse writes an export as it is read (spaces.Export). The generated answer would hold the
// whole file in memory first.
type exportResponse struct {
	ctx    context.Context
	export *spaces.Export
}

func (r exportResponse) VisitGetAccountExportResponse(w http.ResponseWriter) error {
	return r.visit(w)
}

func (r exportResponse) VisitGetSpaceExportResponse(w http.ResponseWriter) error {
	return r.visit(w)
}

func (r exportResponse) visit(w http.ResponseWriter) error {
	header := w.Header()
	header.Set("Content-Type", "application/json")
	header.Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": r.export.Filename}))
	w.WriteHeader(http.StatusOK)
	target := &windowedWriter{w: w, controller: http.NewResponseController(w)}
	if err := r.export.WriteTo(r.ctx, jsonstream.New(target)); err != nil {
		// The status is out, so no error answer can follow. Breaking the connection off tells the client
		// that the file is not complete; a client that went away is no fault of the server.
		level := slog.LevelError
		if r.ctx.Err() != nil {
			level = slog.LevelInfo
		}
		slog.Log(r.ctx, level, "export broken off", "requestId", httpx.RequestID(r.ctx), "error", err)
		panic(http.ErrAbortHandler)
	}
	return nil
}

// windowedWriter gives every write a window of its own and passes Flush on to the connection.
type windowedWriter struct {
	w          http.ResponseWriter
	controller *http.ResponseController
}

func (o *windowedWriter) Write(p []byte) (int, error) {
	if err := o.controller.SetWriteDeadline(time.Now().Add(exportWindow)); err != nil && !errors.Is(err, http.ErrNotSupported) {
		return 0, err
	}
	return o.w.Write(p)
}

func (o *windowedWriter) Flush() error {
	if err := o.controller.Flush(); err != nil && !errors.Is(err, http.ErrNotSupported) {
		return err
	}
	return nil
}
