package routes

import (
	json "encoding/json"
	regexp "regexp"
	time "time"

	fiber "github.com/gofiber/fiber/v3"

	apidoc "github.com/8529398670/MastersClosetTracker/server/apidoc"
	models "github.com/8529398670/MastersClosetTracker/server/models"
	security "github.com/8529398670/MastersClosetTracker/server/security"
)

// The laptops' side of the links on tickets (models/family_link.go). The
// website's side is server/website.

var (
	familyLinkID     = regexp.MustCompile( `^[0-9a-f]{32}$` )
	familyLinkMark   = regexp.MustCompile( `^[0-9a-f]{24}$` )
	familyLinkSealed = regexp.MustCompile( `^[A-Za-z0-9_-]+$` )
)

type familyLinkRow struct {
	ID          string `json:"id" jsonschema_description:"Worked out from the link's secret, which the server never gets."`
	Mark        string `json:"mark" jsonschema_description:"Changes when the card does."`
	Edit        string `json:"edit" jsonschema_description:"What the family changed, sealed, or empty."`
	EditVersion int64  `json:"edit_version" jsonschema_description:"Goes up each time the family saves."`
}

func ( familyLinkRow ) APIName() ( name string ) { name = "FamilyLink"; return }

type familyLinksReply struct {
	Links []familyLinkRow `json:"links"`
	Look  string          `json:"look" jsonschema_description:"How QR codes look on the website, as JSON, or empty. Not sealed."`
}

// @route("GET /api/closet/links", summary="The links on families' tickets",
//     tag="Closet", access=SESSION_ONLY, feature="closet", errors=(409,),
//     description="Every link the public website knows, with what its family changed there and the desk has not "
//         "answered. Sealed: only an unlocked closet opens it.",
// )
func ( handlers *Handlers ) listFamilyLinks( c fiber.Ctx , in *apidoc.None ) ( reply *familyLinksReply , err error ) {
	if _ , err = handlers.closetOpen( c ); err != nil { return }
	links , err := models.ListFamilyLinks( handlers.store( c ) )
	if err != nil { return }
	look , err := models.PassLook( handlers.store( c ) )
	if err != nil { return }
	reply = &familyLinksReply{ Links: []familyLinkRow{} , Look: look }
	for _ , link := range links { reply.Links = append( reply.Links , familyLinkRow{ ID: link.ID , Mark: link.Mark , Edit: link.Edit , EditVersion: link.EditVersion } ) }
	return
}

type familyCardRow struct {
	ID      string `json:"id"`
	Card    string `json:"card" jsonschema_description:"What the family may see, sealed."`
	Mark    string `json:"mark"`
	Answers int64  `json:"answers,omitempty" jsonschema:"minimum=0" jsonschema_description:"The edit_version the desk answered: that edit is dropped, and a newer one stays."`
}

func ( familyCardRow ) APIName() ( name string ) { name = "FamilyCard"; return }

type familyCardsRequest struct {
	Cards  []familyCardRow `json:"cards,omitempty" jsonschema:"maxItems=100" error:"cards must be at most 100"`
	Remove []string        `json:"remove,omitempty" jsonschema:"maxItems=100" jsonschema_description:"Links that no longer open anything." error:"remove must be at most 100 ids"`
	Look   string          `json:"look,omitempty" jsonschema_description:"How QR codes look, as a JSON object. Only from an admin."`
}

// @route("POST /api/closet/links", summary="Give the website families' info",
//     tag="Closet", access=SESSION_ONLY, feature="closet", errors=(409,),
//     description="Keeps cards and forgets links, all or nothing. Safe to send again. look is for admins: from "
//         "anyone else the request is 403.",
// )
func ( handlers *Handlers ) putFamilyLinks( c fiber.Ctx , in *familyCardsRequest ) ( reply *okReply , err error ) {
	if _ , err = handlers.closetOpen( c ); err != nil { return }
	if in.Look != "" {
		var look map[string]string
		if security.ActorFrom( c ).IsAdmin() == false {
			err = refuse( fiber.StatusForbidden , "admin_only" )
			return
		}
		if len( in.Look ) > models.PassLookMaxBytes || json.Unmarshal( []byte( in.Look ) , &look ) != nil || look == nil {
			err = refuse( fiber.StatusBadRequest , "bad_look" )
			return
		}
	}
	cards := []models.FamilyCard{}
	for _ , card := range in.Cards {
		if familyLinkID.MatchString( card.ID ) == false || familyLinkMark.MatchString( card.Mark ) == false || len( card.Card ) > models.FamilyLinkMaxBytes || familyLinkSealed.MatchString( card.Card ) == false {
			err = refuse( fiber.StatusBadRequest , "bad_card" )
			return
		}
		cards = append( cards , models.FamilyCard( card ) )
	}
	for _ , id := range in.Remove {
		if familyLinkID.MatchString( id ) == false {
			err = refuse( fiber.StatusBadRequest , "bad_card" )
			return
		}
	}
	if in.Look != "" {
		if err = models.SetPassLook( handlers.store( c ) , in.Look ); err != nil { return }
	}
	if err = models.PutFamilyCards( handlers.store( c ) , cards , in.Remove , time.Now().UTC() ); err != nil { return }
	reply = &okReply{ Ok: true }
	return
}
