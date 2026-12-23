package api

import (
	"context"
	"errors"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// Connected applications (docs/specification.md 3.30): what the page shows that asks the person, and
// what they have connected in the settings of their account.

func (s *Server) GetApplicationRequest(ctx context.Context, request openapi.GetApplicationRequestRequestObject) (openapi.GetApplicationRequestResponseObject, error) {
	identity, authorization, err := s.connecting(ctx)
	if err != nil {
		return nil, err
	}
	page, ok, err := authorization.Page(ctx, identity, request.Params.Request)
	if err != nil {
		return nil, err
	}
	if !ok {
		return nil, apierror.NotFound()
	}
	answer := openapi.GetApplicationRequest200JSONResponse{
		Application:     openapi.RequestingApplication{Name: page.Request.Name},
		ReturnHost:      page.Request.ReturnHost(),
		ReturnsToDevice: page.Request.ReturnsToDevice(),
		Confirmation:    openapi.ApplicationRequestConfirmation(page.Confirmation),
		Spaces:          make([]openapi.ApplicationRequestSpace, 0, len(page.Spaces)),
	}
	if page.Request.Host != "" {
		answer.Application.Host = &page.Request.Host
	}
	for _, space := range page.Spaces {
		answer.Spaces = append(answer.Spaces, connectableSpace(space))
	}
	return answer, nil
}

func connectableSpace(space auth.ConnectableSpace) openapi.ApplicationRequestSpace {
	shown := openapi.ApplicationRequestSpace{Id: space.Space.ID, Name: space.Space.Name, Icon: space.Space.Icon, Access: openapi.ApplicationAccessClosed}
	if space.Space.IconImageID != nil {
		icon := urls.SpaceIcon(space.Space.ID.String(), space.Space.IconImageID.String())
		shown.IconUrl = &icon
	}
	switch {
	case space.Guest:
		shown.Access = openapi.ApplicationAccessGuest
	case space.Open:
		shown.Access = openapi.ApplicationAccessOpen
	}
	return shown
}

// connecting returns the session of the request and what connects applications; not_found where the installation has none.
func (s *Server) connecting(ctx context.Context) (auth.Identity, *auth.Authorization, error) {
	identity, ok := auth.IdentityFrom(ctx)
	if !ok || identity.Token != nil || identity.Connection != nil {
		return auth.Identity{}, nil, apierror.Unauthenticated()
	}
	if s.authorization == nil {
		return auth.Identity{}, nil, apierror.NotFound()
	}
	return identity, s.authorization, nil
}

func (s *Server) ListConnectedApplications(ctx context.Context, _ openapi.ListConnectedApplicationsRequestObject) (openapi.ListConnectedApplicationsResponseObject, error) {
	identity, authorization, err := s.connecting(ctx)
	if err != nil {
		return nil, err
	}
	connections, err := authorization.Connections().List(ctx, identity.AccountID)
	if err != nil {
		return nil, err
	}
	answer := openapi.ListConnectedApplications200JSONResponse{
		Endpoint: authorization.Endpoint(),
		Items:    make([]openapi.ConnectedApplication, 0, len(connections)),
	}
	for _, connection := range connections {
		shown := openapi.ConnectedApplication{
			Id: connection.ID, Name: connection.Application, Write: connection.Write, ConnectedAt: connection.CreatedAt,
			LastUsedAt: connection.LastUsedAt, ExpiresAt: connection.ExpiresAt, Renews: connection.Renews,
			Spaces: make([]openapi.ApplicationRequestSpace, 0, len(connection.Spaces)),
		}
		if connection.Host != "" {
			shown.Host = &connection.Host
		}
		for _, space := range connection.Spaces {
			shown.Spaces = append(shown.Spaces, connectableSpace(space))
		}
		answer.Items = append(answer.Items, shown)
	}
	return answer, nil
}

func (s *Server) DeleteConnectedApplication(ctx context.Context, request openapi.DeleteConnectedApplicationRequestObject) (openapi.DeleteConnectedApplicationResponseObject, error) {
	identity, authorization, err := s.connecting(ctx)
	if err != nil {
		return nil, err
	}
	err = authorization.Connections().Disconnect(ctx, identity.AccountID, request.ConnectionId)
	if errors.Is(err, auth.ErrNoConnection) {
		return nil, apierror.NotFound()
	}
	if err != nil {
		return nil, err
	}
	return openapi.DeleteConnectedApplication204Response{}, nil
}
