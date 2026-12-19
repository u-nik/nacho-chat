package api

import (
	"bytes"
	"context"
	"encoding/json"
	"mime"
	"net/http"

	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
)

// The workflows of a space, their channels and their runs (docs/specification.md 3.25). Only a signed-in person
// manages and starts them; the description marks every operation here x-token: forbidden.

func workflowRoute(spaceID, workflowID uuid.UUID) string {
	return spaceRoute(spaceID) + "/workflows/" + workflowID.String()
}

func workflowRunRoute(spaceID, workflowID, runID uuid.UUID) string {
	return workflowRoute(spaceID, workflowID) + "/runs/" + runID.String()
}

func (s *Server) ListWorkflows(ctx context.Context, request openapi.ListWorkflowsRequestObject) (openapi.ListWorkflowsResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.workflows.List(ctx, who.Principal(), request.SpaceId, request.Params.Cursor, request.Params.Limit)
	if err != nil {
		return nil, err
	}
	return openapi.ListWorkflows200JSONResponse(list), nil
}

func (s *Server) CreateWorkflow(ctx context.Context, request openapi.CreateWorkflowRequestObject) (openapi.CreateWorkflowResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	workflow, err := s.workflows.Create(ctx, who.Principal(), who.Language, request.SpaceId, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.CreateWorkflow201JSONResponse{
		Body: workflow,
		Headers: openapi.CreateWorkflow201ResponseHeaders{
			ETag: workflow.Etag, Location: workflowRoute(request.SpaceId, workflow.Id),
		},
	}, nil
}

func (s *Server) ExportWorkflow(ctx context.Context, request openapi.ExportWorkflowRequestObject) (openapi.ExportWorkflowResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	file, name, err := s.workflows.Export(ctx, who.Principal(), request.SpaceId, request.WorkflowId)
	if err != nil {
		return nil, err
	}
	return workflowFileResponse{file: file, name: name}, nil
}

// workflowFileResponse writes the file of a workflow as the generated answer would, but without escaping <, > and &:
// a mention stays as it is written, so that the file is no larger than an import takes (workflows.MaxFileBytes).
type workflowFileResponse struct {
	file openapi.WorkflowFile
	name string
}

func (r workflowFileResponse) VisitExportWorkflowResponse(w http.ResponseWriter) error {
	// Written whole first, as the generated answers are: an error is then still an error answer.
	var body bytes.Buffer
	encoder := json.NewEncoder(&body)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(r.file); err != nil {
		return err
	}
	header := w.Header()
	header.Set("Content-Type", "application/json")
	header.Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": r.name}))
	w.WriteHeader(http.StatusOK)
	_, err := w.Write(body.Bytes())
	return err
}

func (s *Server) ListWorkflowTemplates(ctx context.Context, request openapi.ListWorkflowTemplatesRequestObject) (openapi.ListWorkflowTemplatesResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.workflows.Templates(ctx, who.Principal(), who.Language, request.SpaceId)
	if err != nil {
		return nil, err
	}
	return openapi.ListWorkflowTemplates200JSONResponse(list), nil
}

func (s *Server) GetWorkflow(ctx context.Context, request openapi.GetWorkflowRequestObject) (openapi.GetWorkflowResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	workflow, err := s.workflows.Get(ctx, who.Principal(), request.SpaceId, request.WorkflowId)
	if err != nil {
		return nil, err
	}
	return openapi.GetWorkflow200JSONResponse{Body: workflow, Headers: openapi.GetWorkflow200ResponseHeaders{ETag: workflow.Etag}}, nil
}

func (s *Server) UpdateWorkflow(ctx context.Context, request openapi.UpdateWorkflowRequestObject) (openapi.UpdateWorkflowResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	workflow, err := s.workflows.Update(ctx, who.Principal(), request.SpaceId, request.WorkflowId, request.Params.IfMatch, *request.Body)
	if err != nil {
		return nil, err
	}
	return openapi.UpdateWorkflow200JSONResponse{Body: workflow, Headers: openapi.UpdateWorkflow200ResponseHeaders{ETag: workflow.Etag}}, nil
}

func (s *Server) DeleteWorkflow(ctx context.Context, request openapi.DeleteWorkflowRequestObject) (openapi.DeleteWorkflowResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.workflows.Remove(ctx, who.Principal(), request.SpaceId, request.WorkflowId); err != nil {
		return nil, err
	}
	return openapi.DeleteWorkflow204Response{}, nil
}

func (s *Server) PutWorkflowPublication(ctx context.Context, request openapi.PutWorkflowPublicationRequestObject) (openapi.PutWorkflowPublicationResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	workflow, err := s.workflows.Publish(ctx, who.Principal(), request.SpaceId, request.WorkflowId)
	if err != nil {
		return nil, err
	}
	return openapi.PutWorkflowPublication200JSONResponse{
		Body: workflow, Headers: openapi.PutWorkflowPublication200ResponseHeaders{ETag: workflow.Etag},
	}, nil
}

func (s *Server) CreateWorkflowSecret(ctx context.Context, request openapi.CreateWorkflowSecretRequestObject) (openapi.CreateWorkflowSecretResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	created, err := s.workflows.ReissueSecret(ctx, who.Principal(), request.SpaceId, request.WorkflowId)
	if err != nil {
		return nil, err
	}
	return openapi.CreateWorkflowSecret200JSONResponse(created), nil
}

func (s *Server) DeleteWorkflowPublication(ctx context.Context, request openapi.DeleteWorkflowPublicationRequestObject) (openapi.DeleteWorkflowPublicationResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.workflows.Unpublish(ctx, who.Principal(), request.SpaceId, request.WorkflowId); err != nil {
		return nil, err
	}
	return openapi.DeleteWorkflowPublication204Response{}, nil
}

func (s *Server) ListWorkflowChannels(ctx context.Context, request openapi.ListWorkflowChannelsRequestObject) (openapi.ListWorkflowChannelsResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.workflows.ListChannels(ctx, who.Principal(), request.SpaceId, request.WorkflowId)
	if err != nil {
		return nil, err
	}
	return openapi.ListWorkflowChannels200JSONResponse(list), nil
}

func (s *Server) PutWorkflowChannel(ctx context.Context, request openapi.PutWorkflowChannelRequestObject) (openapi.PutWorkflowChannelResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	activation, err := s.workflows.Activate(ctx, who.Principal(), request.SpaceId, request.WorkflowId, request.ConversationId)
	if err != nil {
		return nil, err
	}
	return openapi.PutWorkflowChannel200JSONResponse(activation), nil
}

func (s *Server) DeleteWorkflowChannel(ctx context.Context, request openapi.DeleteWorkflowChannelRequestObject) (openapi.DeleteWorkflowChannelResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.workflows.Deactivate(ctx, who.Principal(), request.SpaceId, request.WorkflowId, request.ConversationId); err != nil {
		return nil, err
	}
	return openapi.DeleteWorkflowChannel204Response{}, nil
}

func (s *Server) CreateWorkflowChannelAddress(ctx context.Context, request openapi.CreateWorkflowChannelAddressRequestObject) (openapi.CreateWorkflowChannelAddressResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	activation, err := s.workflows.Readdress(ctx, who.Principal(), request.SpaceId, request.WorkflowId, request.ConversationId)
	if err != nil {
		return nil, err
	}
	return openapi.CreateWorkflowChannelAddress200JSONResponse(activation), nil
}

func (s *Server) ListWorkflowRuns(ctx context.Context, request openapi.ListWorkflowRunsRequestObject) (openapi.ListWorkflowRunsResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	params := request.Params
	list, err := s.workflows.ListRuns(ctx, who.Principal(), request.SpaceId, request.WorkflowId, params.State, params.Cursor, params.Limit)
	if err != nil {
		return nil, err
	}
	return openapi.ListWorkflowRuns200JSONResponse(list), nil
}

func (s *Server) GetWorkflowRun(ctx context.Context, request openapi.GetWorkflowRunRequestObject) (openapi.GetWorkflowRunResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	run, err := s.workflows.GetRun(ctx, who.Principal(), request.SpaceId, request.WorkflowId, request.RunId)
	if err != nil {
		return nil, err
	}
	return openapi.GetWorkflowRun200JSONResponse(run), nil
}

func (s *Server) PutWorkflowRunCancellation(ctx context.Context, request openapi.PutWorkflowRunCancellationRequestObject) (openapi.PutWorkflowRunCancellationResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	run, err := s.workflows.CancelRun(ctx, who.Principal(), request.SpaceId, request.WorkflowId, request.RunId)
	if err != nil {
		return nil, err
	}
	return openapi.PutWorkflowRunCancellation200JSONResponse(run), nil
}

func (s *Server) ListChannelWorkflows(ctx context.Context, request openapi.ListChannelWorkflowsRequestObject) (openapi.ListChannelWorkflowsResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.workflows.ListOfChannel(ctx, who.Principal(), request.SpaceId, request.ConversationId)
	if err != nil {
		return nil, err
	}
	return openapi.ListChannelWorkflows200JSONResponse(list), nil
}

func (s *Server) CreateWorkflowRun(ctx context.Context, request openapi.CreateWorkflowRunRequestObject) (openapi.CreateWorkflowRunResponseObject, error) {
	who, err := actor(ctx)
	if err != nil {
		return nil, err
	}
	if request.Body == nil {
		return nil, missingBody()
	}
	run, started, err := s.workflows.Start(ctx, who.Principal(), request.SpaceId, request.ConversationId, *request.Body)
	if err != nil {
		return nil, err
	}
	if !started {
		return openapi.CreateWorkflowRun200JSONResponse(run), nil
	}
	return openapi.CreateWorkflowRun201JSONResponse{
		Body:    run,
		Headers: openapi.CreateWorkflowRun201ResponseHeaders{Location: workflowRunRoute(request.SpaceId, run.WorkflowId, run.Id)},
	}, nil
}
