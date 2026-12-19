package routes

import (
	bytes "bytes"
	json "encoding/json"
	errors "errors"
	http "net/http"
	url "net/url"
	regexp "regexp"
	strconv "strconv"
	time "time"

	fiber "github.com/gofiber/fiber/v3"

	apidoc "github.com/8529398670/MastersClosetTracker/server/apidoc"
	closetdb "github.com/8529398670/MastersClosetTracker/server/closetdb"
	logs "github.com/8529398670/MastersClosetTracker/server/logs"
	models "github.com/8529398670/MastersClosetTracker/server/models"
	security "github.com/8529398670/MastersClosetTracker/server/security"
)

// The closet's records, passed between a signed-in browser and E2EEDB
// (server/closetdb). They are sealed in the browser: this server sees ids,
// sizes and times, and never a name or the key that opens them. What it adds
// is who may do what:
//
//   - A viewer reads, a user also writes, and only an admin deletes a family
//     or a visit.
//   - Only an instance an admin gave an E2EEDB key has a closet. Any other
//     has nothing to send, and is refused.
//   - Only a browser session gets here. An API key or MCP tool could not open
//     the records, and deletes by one could not be undone by looking.
//
// The paths under /api/closet are E2EEDB's own less its /api, and the answers
// are its answers, so its browser scripts (static/js/docs_*.js) work over
// them unchanged. Only these few are here; nothing else in E2EEDB is
// reachable.

// closetTopic is what open pages hear when a record changed.
const closetTopic = "closet"

const closetScopeHeader = "X-Closet-Scope"

var errOtherInstance = errors.New( "closet: the page's records are another instance's" )

// closetCollections is where a record may be written, and whether only an
// admin deletes there.
var closetCollections = map[string]bool{ "clients": true , "visits": true , "day_tallies": false , "settings": false }

var closetID = regexp.MustCompile( `^[A-Za-z0-9_-]{1,128}$` )

// RequireCloset makes /api/closet answer 404 while closet.enabled is off.
func ( handlers *Handlers ) RequireCloset( c fiber.Ctx ) ( err error ) {
	if handlers.cfg().Closet.Enabled == false {
		err = notFound( c , "not found" )
		return
	}
	err = c.Next()
	return
}

// closetAnswer is a JSON answer from here, shaped like one of E2EEDB's.
func closetAnswer( c fiber.Ctx , status int , message string , extra fiber.Map ) ( err error ) {
	body := apidoc.ErrorBody( status , message , "" )
	for name , value := range extra { body[ name ] = value }
	err = c.Status( status ).JSON( body )
	return
}

// closetRefusal is the status and word for a request that never got an
// answer. None is a 401: that would tell the page its own sign-in had ended.
func closetRefusal( cause error ) ( status int , message string , ok bool ) {
	ok = true
	switch {
	case errors.Is( cause , closetdb.ErrNotSetUp ):
		status , message = fiber.StatusConflict , "closet_not_set_up"
	case errors.Is( cause , errOtherInstance ):
		status , message = fiber.StatusConflict , "closet_other_instance"
	case errors.Is( cause , closetdb.ErrKeyRefused ):
		status , message = fiber.StatusConflict , "closet_key_refused"
	case errors.Is( cause , closetdb.ErrUnreachable ):
		status , message = fiber.StatusBadGateway , "closet_unreachable"
	default:
		ok = false
	}
	return
}

// closetDo sends one request to E2EEDB with this instance's key.
func ( handlers *Handlers ) closetDo( c fiber.Ctx , method string , path string , body []byte ) ( reply *closetdb.Reply , err error ) {
	// The page says which instance its records are for. The browser may have
	// been signed in to another one in the meantime, in another tab.
	if scope := c.Get( closetScopeHeader ); scope != "" && scope != security.ScopeFrom( c ) {
		err = errOtherInstance
		return
	}
	key , err := models.OpenClosetKey( handlers.store( c ) )
	if err != nil { return }
	reply , err = closetdb.Do( handlers.cfg().Closet.E2EEDBURL , key , method , path , body )
	return
}

// closetPass is closetDo with the answer handed straight on.
func ( handlers *Handlers ) closetPass( c fiber.Ctx , method string , path string , body []byte ) ( status int , err error ) {
	reply , do_err := handlers.closetDo( c , method , path , body )
	if do_err != nil {
		message , known := "" , false
		if status , message , known = closetRefusal( do_err ); known == false {
			err = serverError( c , do_err )
			return
		}
		err = closetAnswer( c , status , message , nil )
		return
	}
	status = reply.Status
	err = closetSend( c , reply )
	return
}

func closetSend( c fiber.Ctx , reply *closetdb.Reply ) ( err error ) {
	if reply.RetryAfter != "" { c.Set( fiber.HeaderRetryAfter , reply.RetryAfter ) }
	c.Set( fiber.HeaderContentType , fiber.MIMEApplicationJSON )
	err = c.Status( reply.Status ).Send( reply.Body )
	return
}

type closetPageRequest struct {
	Offset int `json:"offset,omitempty" query:"offset" jsonschema:"minimum=0" error:"offset must be 0 or more"`
	Limit  int `json:"limit,omitempty" query:"limit" jsonschema:"minimum=1,maximum=1000" error:"limit must be 1-1000"`
}

func ( in closetPageRequest ) query() ( values url.Values ) {
	values = url.Values{}
	if in.Offset > 0 { values.Set( "offset" , strconv.Itoa( in.Offset ) ) }
	if in.Limit > 0 { values.Set( "limit" , strconv.Itoa( in.Limit ) ) }
	return
}

// @route("GET /api/closet/collections", summary="The closet's collections",
//     tag="Closet", access=SESSION_ONLY, feature="closet", reply_type="application/json", errors=(409,),
//     description="E2EEDB's GET /api/collections for the closet: each collection with its sealed keys. 409 "
//         "closet_not_set_up: no access key was added. 409 closet_key_refused: E2EEDB no longer takes it. "
//         "502 closet_unreachable.",
// )
func ( handlers *Handlers ) closetListCollections( c fiber.Ctx , in *closetPageRequest ) ( err error ) {
	_ , err = handlers.closetPass( c , http.MethodGet , "/api/collections?" + in.query().Encode() , nil )
	return
}

type closetDocsRequest struct {
	Collection string `json:"collection" path:"collection"`
	closetPageRequest
	IncludeBody string `json:"include_body,omitempty" query:"include_body" jsonschema:"enum=true" error:"include_body must be true"`
}

// @route("GET /api/closet/collections/{collection}/docs", summary="One collection's records",
//     tag="Closet", access=SESSION_ONLY, feature="closet", reply_type="application/json", errors=(404, 409),
//     description="E2EEDB's GET /api/collections/{collection}/docs: sealed records, a page at a time.",
// )
func ( handlers *Handlers ) closetListDocs( c fiber.Ctx , in *closetDocsRequest ) ( err error ) {
	if _ , known := closetCollections[ in.Collection ]; known == false {
		err = closetAnswer( c , fiber.StatusNotFound , "no such collection" , nil )
		return
	}
	query := in.query()
	if in.IncludeBody != "" { query.Set( "include_body" , "true" ) }
	_ , err = handlers.closetPass( c , http.MethodGet , "/api/collections/" + in.Collection + "/docs?" + query.Encode() , nil )
	return
}

type closetChangesRequest struct {
	Since       int64  `json:"since,omitempty" query:"since" jsonschema:"minimum=0" error:"since must be 0 or more"`
	Limit       int    `json:"limit,omitempty" query:"limit" jsonschema:"minimum=1,maximum=1000" error:"limit must be 1-1000"`
	IncludeBody string `json:"include_body,omitempty" query:"include_body" jsonschema:"enum=true" error:"include_body must be true"`
}

// @route("GET /api/closet/changes", summary="What changed in the closet",
//     tag="Closet", access=SESSION_ONLY, feature="closet", reply_type="application/json", errors=(409, 410),
//     description="E2EEDB's GET /api/changes: every sealed write and delete after change number since. 410 "
//         "sync_expired: start again from 0.",
// )
func ( handlers *Handlers ) closetChanges( c fiber.Ctx , in *closetChangesRequest ) ( err error ) {
	query := url.Values{ "since": { strconv.FormatInt( in.Since , 10 ) } }
	if in.Limit > 0 { query.Set( "limit" , strconv.Itoa( in.Limit ) ) }
	if in.IncludeBody != "" { query.Set( "include_body" , "true" ) }
	_ , err = handlers.closetPass( c , http.MethodGet , "/api/changes?" + query.Encode() , nil )
	return
}

type closetRef struct {
	Collection string `json:"collection"`
	ID         string `json:"id"`
}

type closetGetRequest struct {
	Docs []closetRef `json:"docs" jsonschema:"minItems=1,maxItems=100" error:"docs must name 1-100 records"`
}

// @route("POST /api/closet/docs/get", summary="Read closet records by id",
//     tag="Closet", access=SESSION_ONLY, feature="closet", reply_type="application/json", errors=(404, 409),
//     description="E2EEDB's POST /api/docs/get. The page uses it when a save met someone else's.",
// )
func ( handlers *Handlers ) closetGetDocs( c fiber.Ctx , in *closetGetRequest ) ( err error ) {
	for _ , ref := range in.Docs {
		if _ , known := closetCollections[ ref.Collection ]; known == false || closetID.MatchString( ref.ID ) == false {
			err = closetAnswer( c , fiber.StatusNotFound , "no such collection" , nil )
			return
		}
	}
	body , err := json.Marshal( in )
	if err != nil { return }
	_ , err = handlers.closetPass( c , http.MethodPost , "/api/docs/get" , body )
	return
}

// closetOp is one write or delete, as E2EEDB takes it.
type closetOp struct {
	Op         string `json:"op"`
	Collection string `json:"collection"`
	ID         string `json:"id"`
	Body       string `json:"body,omitempty"`
	IfVersion  *int64 `json:"if_version,omitempty"`
}

// UnmarshalJSON refuses a field it does not know: an if_version spelled wrong
// would otherwise be a write with no condition.
func ( op *closetOp ) UnmarshalJSON( raw []byte ) ( err error ) {
	type plain closetOp
	decoder := json.NewDecoder( bytes.NewReader( raw ) )
	decoder.DisallowUnknownFields()
	err = decoder.Decode( ( *plain )( op ) )
	return
}

type closetBatchRequest struct {
	Atomic bool       `json:"atomic,omitempty"`
	IfFeed string     `json:"if_feed,omitempty" jsonschema:"maxLength=64"`
	Ops    []closetOp `json:"ops" jsonschema:"minItems=1,maxItems=100" error:"ops must be 1-100 writes and deletes"`
}

// closetOpRefused is why this account may not send op, or "". if_version is
// required: without it a write would replace whatever is there, and a second
// send of one whose answer was lost would count as another edit.
func closetOpRefused( op closetOp , is_admin bool ) ( status int , reason string ) {
	admin_deletes , known := closetCollections[ op.Collection ]
	switch {
	case known == false:
		status , reason = fiber.StatusForbidden , "no such collection"
	case closetID.MatchString( op.ID ) == false || ( op.Op != "set" && op.Op != "delete" ):
		status , reason = fiber.StatusBadRequest , "bad_op"
	case op.IfVersion == nil && op.Op == "set":
		status , reason = fiber.StatusBadRequest , "if_version_required"
	case op.Op == "delete" && admin_deletes && is_admin == false:
		status , reason = fiber.StatusForbidden , "admin_only"
	}
	return
}

// closetBatch sends saved-up work. What this account may not do is refused op
// by op and the rest goes on: refusing the request whole would leave a
// laptop's queue stuck behind one delete.
//
// @route("POST /api/closet/docs/batch", summary="Save and delete closet records",
//     tag="Closet", access=SESSION_ONLY, feature="closet", reply_type="application/json", errors=(409, 413),
//     description="E2EEDB's POST /api/docs/batch, with one result for each op. Deleting in clients or visits is "
//         "for admins: for anyone else that op's result is 403 admin_only and the others still apply. With "
//         "atomic, any refusal is 409 batch_refused and nothing is written.",
// )
func ( handlers *Handlers ) closetBatch( c fiber.Ctx , in *closetBatchRequest ) ( err error ) {
	is_admin := security.ActorFrom( c ).IsAdmin()
	results := make( []json.RawMessage , len( in.Ops ) )
	sent := []closetOp{}
	places := []int{}
	for index , op := range in.Ops {
		status , reason := closetOpRefused( op , is_admin )
		if reason == "" {
			sent = append( sent , op )
			places = append( places , index )
			continue
		}
		results[ index ] , _ = json.Marshal( fiber.Map{ "status": status , "collection": op.Collection , "id": op.ID , "error": reason } )
	}
	if len( sent ) < len( in.Ops ) && in.Atomic {
		for _ , index := range places {
			op := in.Ops[ index ]
			results[ index ] , _ = json.Marshal( fiber.Map{ "status": fiber.StatusFailedDependency , "collection": op.Collection , "id": op.ID , "error": "not_applied" } )
		}
		err = closetAnswer( c , fiber.StatusConflict , "batch_refused" , fiber.Map{ "results": results } )
		return
	}
	if len( sent ) == 0 {
		err = c.JSON( fiber.Map{ "results": results } )
		return
	}
	body , err := json.Marshal( closetBatchRequest{ Atomic: in.Atomic , IfFeed: in.IfFeed , Ops: sent } )
	if err != nil { return }
	reply , do_err := handlers.closetDo( c , http.MethodPost , "/api/docs/batch" , body )
	if do_err != nil {
		// The work may have landed all the same: whoever is watching looks.
		if errors.Is( do_err , closetdb.ErrUnreachable ) { handlers.Changes.Tell( security.ScopeFrom( c ) , closetTopic ) }
		status , message , known := closetRefusal( do_err )
		if known == false { return serverError( c , do_err ) }
		return closetAnswer( c , status , message , nil )
	}
	if reply.Status != fiber.StatusOK {
		err = closetSend( c , reply )
		return
	}
	handlers.Changes.Tell( security.ScopeFrom( c ) , closetTopic )
	if len( sent ) == len( in.Ops ) {
		err = closetSend( c , reply )
		return
	}
	answered := struct{ Results []json.RawMessage `json:"results"` }{}
	if json.Unmarshal( reply.Body , &answered ) != nil || len( answered.Results ) != len( sent ) {
		err = closetAnswer( c , fiber.StatusBadGateway , "closet_unreachable" , nil )
		return
	}
	for at , index := range places { results[ index ] = answered.Results[ at ] }
	err = c.JSON( fiber.Map{ "results": results } )
	return
}

type closetStatusReply struct {
	Ready     bool       `json:"ready" jsonschema_description:"Whether an access key was added and closet.e2eedb_url is set."`
	HasURL    bool       `json:"has_url" jsonschema_description:"Whether closet.e2eedb_url is set."`
	SavedAt   *time.Time `json:"saved_at" jsonschema_description:"When the access key was added, or null."`
	ExpiresAt *time.Time `json:"expires_at" jsonschema_description:"When E2EEDB stops taking the access key, or null when it never does or there is none."`
}

// @route("GET /api/closet/status", summary="Whether the closet is set up",
//     tag="Closet", access=SESSION_ONLY, feature="closet",
// )
func ( handlers *Handlers ) closetStatus( c fiber.Ctx , in *apidoc.None ) ( reply *closetStatusReply , err error ) {
	key , err := models.GetClosetKey( handlers.store( c ) )
	if err != nil { return }
	reply = newClosetStatus( key , handlers.cfg().Closet.E2EEDBURL != "" )
	return
}

func newClosetStatus( key *models.ClosetKey , has_url bool ) ( reply *closetStatusReply ) {
	reply = &closetStatusReply{ HasURL: has_url , Ready: has_url && key != nil }
	if key == nil { return }
	saved := key.SavedAt
	reply.SavedAt = &saved
	if key.ExpiresAt.IsZero() == false {
		expires := key.ExpiresAt
		reply.ExpiresAt = &expires
	}
	return
}

type closetKeyRequest struct {
	APIKey string `json:"api_key" jsonschema:"minLength=8,maxLength=300" jsonschema_description:"The API key inside the E2EEDB access key. Never the access key itself: its other half opens the records." error:"that is not an E2EEDB API key"`
}

// setClosetKey takes the half of the access key this server needs. It is
// tried first, so a wrong or narrower key never replaces a working one, and
// it must be for the closet alone: a key to a whole E2EEDB account would
// reach far more than this app should.
//
// @route("POST /api/admin/closet/key", summary="Add or replace the closet's access key",
//     tag="Closet", role=ADMIN, access=SESSION_ONLY, feature="closet", errors=(409,),
//     description="Kept encrypted and never shown again. It must be an E2EEDB access key scoped to the "
//         "collection closet that may write. 409: closet_not_set_up (closet.e2eedb_url is empty), "
//         "closet_key_refused, closet_key_wrong_scope or closet_unreachable.",
// )
func ( handlers *Handlers ) setClosetKey( c fiber.Ctx , in *closetKeyRequest ) ( reply *closetStatusReply , err error ) {
	answer , do_err := closetdb.Do( handlers.cfg().Closet.E2EEDBURL , in.APIKey , http.MethodGet , "/api/docs/access" , nil )
	if do_err != nil {
		_ , message , known := closetRefusal( do_err )
		if known == false { return nil , do_err }
		return nil , refuse( fiber.StatusConflict , message )
	}
	access := struct {
		Collection string     `json:"collection"`
		Write      bool       `json:"write"`
		ExpiresAt  *time.Time `json:"expires_at"`
	}{}
	if answer.Status != fiber.StatusOK || json.Unmarshal( answer.Body , &access ) != nil {
		return nil , refuse( fiber.StatusConflict , "closet_key_refused" )
	}
	if access.Collection != "closet" || access.Write == false {
		return nil , refuse( fiber.StatusConflict , "closet_key_wrong_scope" )
	}
	expires := time.Time{}
	if access.ExpiresAt != nil { expires = *access.ExpiresAt }
	saved , err := models.SaveClosetKey( handlers.store( c ) , in.APIKey , expires , security.UserFrom( c ).ID )
	if err != nil { return }
	handlers.audit( c , logs.KindAdmin , "closet access key saved" , fiber.Map{ "expires_at": access.ExpiresAt } )
	handlers.Changes.Tell( security.ScopeFrom( c ) , closetTopic )
	reply = newClosetStatus( saved , true )
	return
}

type closetLaptopReply struct {
	Laptop string `json:"laptop" jsonschema_description:"This browser's credential, for POST /api/closet/laptops/check. Shown once."`
}

// @route("POST /api/closet/laptops", summary="Remember a browser that keeps an offline copy",
//     tag="Closet", access=SESSION_ONLY, feature="closet", status=201,
//     description="So that the browser can be told to delete its copy once this account is disabled or deleted.",
// )
func ( handlers *Handlers ) addClosetLaptop( c fiber.Ctx , in *apidoc.None ) ( reply *closetLaptopReply , err error ) {
	credential , err := models.AddClosetLaptop( handlers.store( c ) , security.UserFrom( c ).ID )
	if err != nil { return }
	reply = &closetLaptopReply{ Laptop: credential }
	return
}

type closetLaptopCheckRequest struct {
	Laptop string `json:"laptop" jsonschema:"maxLength=300"`
}

type closetLaptopCheckReply struct {
	Clear bool `json:"clear" jsonschema_description:"Delete the offline copy: the account was disabled, expired or deleted. false for anything not known."`
}

// checkClosetLaptop is asked by a browser whose sign-in has ended, which is
// why it is public. It answers one thing, to whoever holds the credential.
//
// @route("POST /api/closet/laptops/check", summary="Whether a browser must delete its offline copy",
//     tag="Closet", access=PUBLIC, feature="closet",
// )
func ( handlers *Handlers ) checkClosetLaptop( c fiber.Ctx , in *closetLaptopCheckRequest ) ( reply *closetLaptopCheckReply , err error ) {
	reply = &closetLaptopCheckReply{}
	store , bind_err := handlers.Guard.Bind( c , in.Laptop )
	if bind_err != nil { return }
	reply.Clear , err = models.ClosetLaptopMustClear( store , in.Laptop )
	return
}
