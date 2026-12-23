package api

import (
	"context"

	"github.com/u-nik/nacho-chat/apps/server/internal/api/openapi"
	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// Connected applications (docs/specification.md 3.30): what the page shows that asks the person.

func (s *Server) GetApplicationRequest(ctx context.Context, request openapi.GetApplicationRequestRequestObject) (openapi.GetApplicationRequestResponseObject, error) {
	identity, ok := auth.IdentityFrom(ctx)
	if !ok || identity.Token != nil {
		return nil, apierror.Unauthenticated()
	}
	if s.authorization == nil {
		return nil, apierror.NotFound()
	}
	page, ok, err := s.authorization.Page(ctx, identity, request.Params.Request)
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
		answer.Spaces = append(answer.Spaces, shown)
	}
	return answer, nil
}
