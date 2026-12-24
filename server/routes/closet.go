package routes

import (
	bytes "bytes"
	json "encoding/json"
	errors "errors"
	regexp "regexp"
	time "time"

	fiber "github.com/gofiber/fiber/v3"

	apidoc "github.com/8529398670/MastersClosetTracker/server/apidoc"
	logs "github.com/8529398670/MastersClosetTracker/server/logs"
	models "github.com/8529398670/MastersClosetTracker/server/models"
	security "github.com/8529398670/MastersClosetTracker/server/security"
)

// The closet's records, kept in the app's database
// (models/closet_records.go) and worked on in signed-in browsers. They are
// sealed in the browser: this server sees ids, sizes and times, and never a
// name or the key that opens them. What it adds is who may do what:
//
//   - A viewer reads, a user also writes, and only an admin deletes a family
//     or a visit, writes or deletes a setting, starts the closet, or replaces
//     its key.
//   - Only a browser session gets here. An API key or MCP tool could not open
//     the records, and deletes by one could not be undone by looking.
//
// The paths under /api/closet and their answers are those E2EEDB's browser
// client expects (static/js/closet/docs_*.js), less its /api.

// closetTopic is what open pages hear when a record changed.
const closetTopic = "closet"

const (
	// closetKeyHeader is the id of the closet key the page holds. One that was
	// replaced is told so, before it fetches records it cannot open.
	closetKeyHeader = "X-Closet-Key"
	// closetPageBytes ends a page of records early, so a request cannot ask
	// for gigabytes.
	closetPageBytes = 8 << 20
	closetBatchMax  = 100
)

var (
	errClosetReplaced = errors.New( "closet_key_replaced" )
)

// closetCollections is where a record may be written, and whether only an
// admin deletes there.
var closetCollections = map[string]bool{ "clients": true , "visits": true , "day_tallies": false , closetSettings: true }

// closetSettings is what every laptop uses, the website key among them. The
// server cannot read which setting a record is, so only an admin writes any.
const closetSettings = "settings"

// closetOwnerSettings are the settings only the owner may change: the public
// website's address and its key (static/js/closet/desk.js).
var closetOwnerSettings = map[string]bool{ "ticket-public_url": true , "website-key": true }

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

// closetRefusal is the answer to what the store said no with, or cause itself
// when that is a failure of the server.
func closetRefusal( cause error ) ( err error ) {
	var conflict *models.ClosetConflict
	err = cause
	switch {
	case errors.As( cause , &conflict ):
		err = refuse( fiber.StatusConflict , "version_conflict" , fiber.Map{ "current_version": conflict.Current , "live": conflict.Live } )
	case errors.Is( cause , models.ErrClosetNotFound ):
		err = refuse( fiber.StatusNotFound , cause.Error() )
	case errors.Is( cause , models.ErrClosetBadBody ) , errors.Is( cause , models.ErrClosetBadLock ):
		err = refuse( fiber.StatusBadRequest , cause.Error() )
	case errors.Is( cause , models.ErrClosetTooLarge ):
		err = refuse( fiber.StatusRequestEntityTooLarge , cause.Error() , fiber.Map{ "max_bytes": models.ClosetMaxDocBytes } )
	case errors.Is( cause , models.ErrClosetSyncExpired ):
		err = refuse( fiber.StatusGone , cause.Error() )
	case errors.Is( cause , models.ErrClosetNotSetUp ) , errors.Is( cause , models.ErrClosetExists ) , errors.Is( cause , models.ErrClosetStaleKey ) ,
		errors.Is( cause , models.ErrClosetFeedChanged ) , errors.Is( cause , models.ErrClosetNotReplacing ) ,
		errors.Is( cause , errClosetReplaced ):
		err = refuse( fiber.StatusConflict , cause.Error() )
	}
	return
}

// closetOpen is the closet's state, once the page is known to hold the key
// in use.
func ( handlers *Handlers ) closetOpen( c fiber.Ctx ) ( state *models.ClosetState , err error ) {
	state , err = models.GetClosetState( handlers.store( c ) )
	if key := c.Get( closetKeyHeader ); err == nil && key != "" && key != state.KeyID { err = errClosetReplaced }
	if err != nil { err = closetRefusal( err ) }
	return
}

// closetDocRow is one record. Body is left out of a list that did not ask for
// bodies, and of a delete.
type closetDocRow struct {
	Collection string    `json:"collection"`
	ID         string    `json:"id"`
	Version    int64     `json:"version" jsonschema_description:"Goes up by one on every write and delete."`
	Seq        int64     `json:"seq" jsonschema_description:"Change number, for GET /api/closet/changes?since=."`
	UpdatedAt  time.Time `json:"updated_at"`
	Size       int       `json:"size" jsonschema_description:"Bytes of ciphertext; 0 for a delete."`
	Deleted    bool      `json:"deleted"`
	Body       string    `json:"body,omitempty" jsonschema_description:"The sealed record, in base64. Only the closet key opens it."`
}

func ( closetDocRow ) APIName() ( name string ) { name = "ClosetRecord"; return }

func newClosetDocRow( doc models.ClosetDoc , with_body bool ) ( row closetDocRow ) {
	row = closetDocRow{ Collection: doc.Collection , ID: doc.ID , Version: doc.Version , Seq: doc.Seq , UpdatedAt: doc.UpdatedAt , Size: doc.Size , Deleted: doc.Deleted }
	if with_body { row.Body = doc.Body }
	return
}

type closetPageRequest struct {
	Offset int `json:"offset,omitempty" query:"offset" jsonschema:"minimum=0" error:"offset must be 0 or more"`
	Limit  int `json:"limit,omitempty" query:"limit" jsonschema:"minimum=1,maximum=1000" error:"limit must be 1-1000"`
}

func closetLimit( limit int ) int {
	if limit == 0 { return 200 }
	return limit
}

type closetCollectionRow struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	Parent    string    `json:"parent"`
	Position  int       `json:"position"`
	Version   int64     `json:"version"`
	UpdatedAt time.Time `json:"updated_at"`
	Lock      string    `json:"lock,omitempty" jsonschema_description:"The collection's keys, sealed with the closet key."`
	Count     int       `json:"count"`
	Bytes     int64     `json:"bytes"`
}

func ( closetCollectionRow ) APIName() ( name string ) { name = "ClosetCollection"; return }

type closetCollectionsReply struct {
	Collections  []closetCollectionRow `json:"collections"`
	Total        int                   `json:"total"`
	MaxDocBytes  int                   `json:"max_doc_bytes"`
	MaxBatch     int                   `json:"max_batch"`
	MaxBodyBytes int                   `json:"max_body_bytes" jsonschema_description:"Largest one request may be, as sent."`
}

// @route("GET /api/closet/collections", summary="The closet's collections",
//     tag="Closet", access=SESSION_ONLY, feature="closet", errors=(409,),
//     description="Each collection with its sealed keys and what it holds, all in one page. 409 "
//         "closet_not_set_up: no closet was made. 409 closet_key_replaced: the key this page holds is not "
//         "the one in use.",
// )
func ( handlers *Handlers ) closetListCollections( c fiber.Ctx , in *apidoc.None ) ( reply *closetCollectionsReply , err error ) {
	state , err := handlers.closetOpen( c )
	if err != nil { return }
	counts , err := models.ClosetCounts( handlers.store( c ) )
	if err != nil { return }
	rows := []closetCollectionRow{ { ID: models.ClosetRoot , Name: models.ClosetRoot , Version: 1 , UpdatedAt: state.At } }
	for index , id := range models.ClosetCollections {
		rows = append( rows , closetCollectionRow{ ID: id , Name: id , Parent: models.ClosetRoot , Position: index , Version: 1 , UpdatedAt: state.At , Lock: state.Locks[ id ] , Count: counts[ id ].Docs , Bytes: counts[ id ].Bytes } )
	}
	reply = &closetCollectionsReply{ Collections: rows , Total: len( rows ) , MaxDocBytes: models.ClosetMaxDocBytes , MaxBatch: closetBatchMax , MaxBodyBytes: handlers.cfg().BodyLimit }
	return
}

type closetDocsRequest struct {
	Collection string `json:"collection" path:"collection"`
	closetPageRequest
	IncludeBody string `json:"include_body,omitempty" query:"include_body" jsonschema:"enum=true" error:"include_body must be true"`
}

type closetDocsReply struct {
	Docs  []closetDocRow `json:"docs"`
	Total int            `json:"total"`
	Next  *int           `json:"next" jsonschema_description:"The next page's offset, or null."`
}

// @route("GET /api/closet/collections/{collection}/docs", summary="One collection's records",
//     tag="Closet", access=SESSION_ONLY, feature="closet", errors=(404, 409),
//     description="Sealed records by id, a page at a time. A page ends early at 8 MiB of them.",
// )
func ( handlers *Handlers ) closetListDocs( c fiber.Ctx , in *closetDocsRequest ) ( reply *closetDocsReply , err error ) {
	if _ , known := closetCollections[ in.Collection ]; known == false {
		err = refuse( fiber.StatusNotFound , "no such collection" )
		return
	}
	if _ , err = handlers.closetOpen( c ); err != nil { return }
	docs , total , err := models.ClosetList( handlers.store( c ) , in.Collection , in.Offset , closetLimit( in.Limit ) , closetPageBytes )
	if err != nil { return }
	reply = &closetDocsReply{ Docs: []closetDocRow{} , Total: total }
	for _ , doc := range docs { reply.Docs = append( reply.Docs , newClosetDocRow( doc , in.IncludeBody != "" ) ) }
	if end := in.Offset + len( docs ); end < total { reply.Next = &end }
	return
}

type closetChangesRequest struct {
	Since       int64  `json:"since,omitempty" query:"since" jsonschema:"minimum=0" error:"since must be 0 or more"`
	Limit       int    `json:"limit,omitempty" query:"limit" jsonschema:"minimum=1,maximum=1000" error:"limit must be 1-1000"`
	IncludeBody string `json:"include_body,omitempty" query:"include_body" jsonschema:"enum=true" error:"include_body must be true"`
}

type closetChangesReply struct {
	Feed      string         `json:"feed" jsonschema_description:"Names this run of change numbers. When it is another one, start again from 0 and keep what was not sent."`
	Changes   []closetDocRow `json:"changes"`
	NextSince int64          `json:"next_since"`
	More      bool           `json:"more"`
}

// @route("GET /api/closet/changes", summary="What changed in the closet",
//     tag="Closet", access=SESSION_ONLY, feature="closet", errors=(409, 410),
//     description="Every sealed write and delete after change number since, oldest first. 410 sync_expired: "
//         "start again from 0.",
// )
func ( handlers *Handlers ) closetChanges( c fiber.Ctx , in *closetChangesRequest ) ( reply *closetChangesReply , err error ) {
	if _ , err = handlers.closetOpen( c ); err != nil { return }
	page , err := models.ClosetChanges( handlers.store( c ) , in.Since , closetLimit( in.Limit ) , closetPageBytes )
	if err != nil {
		err = closetRefusal( err )
		return
	}
	reply = &closetChangesReply{ Feed: page.Feed , Changes: []closetDocRow{} , NextSince: in.Since , More: page.More }
	for _ , doc := range page.Docs {
		reply.Changes = append( reply.Changes , newClosetDocRow( doc , in.IncludeBody != "" ) )
		reply.NextSince = doc.Seq
	}
	return
}

type closetRef struct {
	Collection string `json:"collection"`
	ID         string `json:"id"`
}

type closetGetRequest struct {
	Docs []closetRef `json:"docs" jsonschema:"minItems=1,maxItems=100" error:"docs must name 1-100 records"`
}

type closetFoundRow struct {
	closetRef
	Doc *closetDocRow `json:"doc,omitempty" jsonschema_description:"Left out when there is none."`
}

func ( closetFoundRow ) APIName() ( name string ) { name = "ClosetFound"; return }

type closetGetReply struct {
	Docs []closetFoundRow `json:"docs" jsonschema_description:"One for each asked for, in order."`
	More bool             `json:"more" jsonschema_description:"The answer ended early, at 8 MiB: ask again for the rest."`
}

// @route("POST /api/closet/docs/get", summary="Read closet records by id",
//     tag="Closet", access=SESSION_ONLY, feature="closet", errors=(404, 409),
//     description="The page uses it when a save met someone else's.",
// )
func ( handlers *Handlers ) closetGetDocs( c fiber.Ctx , in *closetGetRequest ) ( reply *closetGetReply , err error ) {
	if _ , err = handlers.closetOpen( c ); err != nil { return }
	places := [][2]string{}
	for _ , ref := range in.Docs {
		if _ , known := closetCollections[ ref.Collection ]; known == false || closetID.MatchString( ref.ID ) == false {
			err = refuse( fiber.StatusNotFound , "no such collection" )
			return
		}
		places = append( places , [2]string{ ref.Collection , ref.ID } )
	}
	docs , err := models.ClosetGet( handlers.store( c ) , places )
	if err != nil { return nil , closetRefusal( err ) }
	reply = &closetGetReply{ Docs: []closetFoundRow{} }
	used := 0
	for index , doc := range docs {
		row := closetFoundRow{ closetRef: in.Docs[ index ] }
		if doc != nil {
			if used += doc.Size; index > 0 && used > closetPageBytes { reply.More = true; return }
			found := newClosetDocRow( *doc , true )
			row.Doc = &found
		}
		reply.Docs = append( reply.Docs , row )
	}
	return
}

// closetOp is one write or delete.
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

// closetOpRefused is why this account may not send op, or nil. if_version is
// required for a write: without it one would replace whatever is there, and a
// second send of one whose answer was lost would count as another edit.
func closetOpRefused( c fiber.Ctx , op closetOp ) ( refused error ) {
	is_admin := security.ActorFrom( c ).IsAdmin()
	admin_deletes , known := closetCollections[ op.Collection ]
	switch {
	case known == false:
		refused = refuse( fiber.StatusForbidden , "no such collection" )
	case closetID.MatchString( op.ID ) == false || ( op.Op != "set" && op.Op != "delete" ) || ( op.IfVersion != nil && *op.IfVersion < 0 ):
		refused = refuse( fiber.StatusBadRequest , "bad_op" )
	case op.IfVersion == nil && op.Op == "set":
		refused = refuse( fiber.StatusBadRequest , "if_version_required" )
	case is_admin == false && ( ( op.Op == "delete" && admin_deletes ) || op.Collection == closetSettings ):
		refused = refuse( fiber.StatusForbidden , "admin_only" )
	case op.Collection == closetSettings && closetOwnerSettings[ op.ID ] && security.IsOwner( c ) == false:
		refused = refuse( fiber.StatusForbidden , "owner_only" )
	}
	return
}

// closetResultRow is what became of one op.
type closetResultRow struct {
	Status         int           `json:"status" jsonschema_description:"200, 400, 403, 404, 409 or 413. 424 not_applied: fine by itself, but atomic was set and another op was refused."`
	Collection     string        `json:"collection"`
	ID             string        `json:"id"`
	Doc            *closetDocRow `json:"doc,omitempty" jsonschema_description:"On 200: the record as it is now, without its body."`
	Repeated       bool          `json:"repeated,omitempty" jsonschema_description:"An earlier send of this already did it."`
	Error          string        `json:"error,omitempty"`
	CurrentVersion any           `json:"current_version,omitempty" jsonschema_description:"With version_conflict; 0 when there is no such record."`
	Live           any           `json:"live,omitempty" jsonschema_description:"With version_conflict: whether there is such a record."`
	MaxBytes       any           `json:"max_bytes,omitempty" jsonschema_description:"With doc_too_large."`
}

func ( closetResultRow ) APIName() ( name string ) { name = "ClosetResult"; return }

func newClosetResultRow( op closetOp , result models.ClosetOpResult , applied bool ) ( row closetResultRow , err error ) {
	row = closetResultRow{ Collection: op.Collection , ID: op.ID , Repeated: result.Repeated }
	switch {
	case result.Err != nil:
		var refused *refusal
		if errors.As( closetRefusal( result.Err ) , &refused ) == false { return row , result.Err }
		row.Status , row.Error = refused.status , refused.message
		row.CurrentVersion , row.Live , row.MaxBytes = refused.extra[ "current_version" ] , refused.extra[ "live" ] , refused.extra[ "max_bytes" ]
	case applied == false && result.Repeated == false:
		row.Status , row.Error = fiber.StatusFailedDependency , "not_applied"
	default:
		doc := newClosetDocRow( result.Doc , false )
		row.Status , row.Doc = fiber.StatusOK , &doc
	}
	return
}

type closetBatchReply struct {
	Results []closetResultRow `json:"results" jsonschema_description:"One for each op, in order."`
}

// closetBatch takes saved-up work. What this account may not do is refused op
// by op and the rest goes on: refusing the request whole would leave a
// laptop's queue stuck behind one delete.
//
// @route("POST /api/closet/docs/batch", summary="Save and delete closet records",
//     tag="Closet", access=SESSION_ONLY, feature="closet", errors=(409, 413),
//     description="Up to 100 writes and deletes in one transaction, with one result for each op. Safe to send "
//         "again as it was after a lost answer. Deleting in clients or visits, and any write or delete in "
//         "settings, is for admins: for anyone else that op's result is 403 admin_only and the others still "
//         "apply. The public website's address and key are for the owner: 403 owner_only for another admin. With atomic, any refusal is 409 batch_refused and nothing is written. 409 feed_changed: the numbers if_version came from went back.",
// )
func ( handlers *Handlers ) closetBatch( c fiber.Ctx , in *closetBatchRequest ) ( reply *closetBatchReply , err error ) {
	if _ , err = handlers.closetOpen( c ); err != nil { return }
	seen := map[closetRef]bool{}
	ops := []models.ClosetOp{}
	for _ , op := range in.Ops {
		at := closetRef{ op.Collection , op.ID }
		if seen[ at ] {
			err = refuse( fiber.StatusBadRequest , "ops has the same record twice" )
			return
		}
		seen[ at ] = true
		ops = append( ops , models.ClosetOp{ Delete: op.Op == "delete" , Collection: op.Collection , ID: op.ID , Body: op.Body , IfVersion: op.IfVersion , Refused: closetOpRefused( c , op ) } )
	}
	results , applied , err := models.ClosetBatch( handlers.store( c ) , ops , in.IfFeed , in.Atomic )
	if err != nil {
		err = closetRefusal( err )
		return
	}
	rows , wrote := make( []closetResultRow , len( results ) ) , false
	for index , result := range results {
		if rows[ index ] , err = newClosetResultRow( in.Ops[ index ] , result , applied ); err != nil { return }
		wrote = wrote || ( applied && result.Err == nil && result.Repeated == false )
	}
	if wrote { handlers.Changes.Tell( closetTopic ) }
	if applied == false {
		err = refuse( fiber.StatusConflict , "batch_refused" , fiber.Map{ "results": rows } )
		return
	}
	reply = &closetBatchReply{ Results: rows }
	return
}

type closetStatusReply struct {
	Ready     bool       `json:"ready" jsonschema_description:"Whether the closet has been set up."`
	KeyID     string     `json:"key_id" jsonschema_description:"Which closet key is in use. It says nothing about the key itself."`
	KeySince  *time.Time `json:"key_since" jsonschema_description:"When that key was made, or null."`
	WebsiteKey string    `json:"website_key" jsonschema_description:"The public half of the website key from config.yaml, or empty. Not a secret."`
}

// @route("GET /api/closet/status", summary="Whether the closet is set up",
//     tag="Closet", access=SESSION_ONLY, feature="closet",
// )
func ( handlers *Handlers ) closetStatus( c fiber.Ctx , in *apidoc.None ) ( reply *closetStatusReply , err error ) {
	state , err := models.GetClosetState( handlers.store( c ) )
	website := handlers.cfg().WebsiteKey
	if errors.Is( err , models.ErrClosetNotSetUp ) { return &closetStatusReply{ WebsiteKey: website } , nil }
	if err != nil { return }
	reply = &closetStatusReply{ Ready: true , KeyID: state.KeyID , KeySince: &state.At , WebsiteKey: website }
	return
}

type closetLocksRequest struct {
	Locks map[string]string `json:"locks" jsonschema_description:"Each collection's keys, sealed in the browser with the closet key. Never the closet key itself."`
}

type closetKeyReply struct {
	KeyID string `json:"key_id"`
}

// createCloset starts the closet. The browser made its key, and nothing in
// the request opens a record.
//
// @route("POST /api/admin/closet", summary="Create the closet",
//     tag="Closet", role=ADMIN, access=SESSION_ONLY, feature="closet", status=201, errors=(409,),
//     description="There is one closet. 409 closet_exists: it was made already.",
// )
func ( handlers *Handlers ) createCloset( c fiber.Ctx , in *closetLocksRequest ) ( reply *closetKeyReply , err error ) {
	state , err := models.CreateCloset( handlers.store( c ) , in.Locks )
	if err != nil {
		err = closetRefusal( err )
		return
	}
	handlers.audit( c , logs.KindAdmin , "closet created" , fiber.Map{ "key_id": state.KeyID } )
	handlers.Changes.Tell( closetTopic )
	reply = &closetKeyReply{ KeyID: state.KeyID }
	return
}

// @route("POST /api/admin/closet/key", summary="Start replacing the closet key",
//     tag="Closet", role=ADMIN, access=SESSION_ONLY, feature="closet", errors=(409,),
//     description="For a lost laptop. Follow with every record sealed again (POST /api/admin/closet/key/records) "
//         "and POST /api/admin/closet/key/commit. Until then nothing changes for anyone. Starting again drops "
//         "what an earlier start had.",
// )
func ( handlers *Handlers ) startClosetKey( c fiber.Ctx , in *closetLocksRequest ) ( reply *closetKeyReply , err error ) {
	if _ , err = handlers.closetOpen( c ); err != nil { return }
	key_id , err := models.StartClosetKeys( handlers.store( c ) , in.Locks )
	if err != nil {
		err = closetRefusal( err )
		return
	}
	handlers.audit( c , logs.KindAdmin , "closet key replacement started" , fiber.Map{ "key_id": key_id } )
	reply = &closetKeyReply{ KeyID: key_id }
	return
}

type closetStageRow struct {
	closetRef
	Version int64  `json:"version" jsonschema:"minimum=1" jsonschema_description:"The version it was sealed again from."`
	Body    string `json:"body"`
}

type closetStageRequest struct {
	KeyID string           `json:"key_id"`
	Docs  []closetStageRow `json:"docs" jsonschema:"minItems=1,maxItems=100" error:"docs must be 1-100 records"`
}

// @route("POST /api/admin/closet/key/records", summary="Send records sealed with the new closet key",
//     tag="Closet", role=ADMIN, access=SESSION_ONLY, feature="closet", errors=(409, 413),
//     description="They wait beside the live ones until the commit. 409 not_replacing: another replacement was "
//         "started, or this one was finished or dropped after a day.",
// )
func ( handlers *Handlers ) stageClosetKey( c fiber.Ctx , in *closetStageRequest ) ( reply *okReply , err error ) {
	ops := []models.ClosetOp{}
	for index := range in.Docs {
		doc := &in.Docs[ index ]
		if _ , known := closetCollections[ doc.Collection ]; known == false || closetID.MatchString( doc.ID ) == false {
			err = refuse( fiber.StatusBadRequest , "bad_op" )
			return
		}
		ops = append( ops , models.ClosetOp{ Collection: doc.Collection , ID: doc.ID , Body: doc.Body , IfVersion: &doc.Version } )
	}
	if err = models.StageCloset( handlers.store( c ) , in.KeyID , ops ); err != nil {
		err = closetRefusal( err )
		return
	}
	reply = &okReply{ Ok: true }
	return
}

type closetCommitRequest struct {
	KeyID string `json:"key_id"`
}

type closetCommitReply struct {
	Done    bool        `json:"done"`
	Missing []closetRef `json:"missing" jsonschema_description:"When not done: up to 100 records to send first, because they were never sent or changed since."`
}

// @route("POST /api/admin/closet/key/commit", summary="Finish replacing the closet key",
//     tag="Closet", role=ADMIN, access=SESSION_ONLY, feature="closet", errors=(409,),
//     description="Puts every record sealed with the new key in place at once, or nothing. Afterwards a page "
//         "with the old key gets 409 closet_key_replaced.",
// )
func ( handlers *Handlers ) commitClosetKey( c fiber.Ctx , in *closetCommitRequest ) ( reply *closetCommitReply , err error ) {
	missing , err := models.CommitClosetKeys( handlers.store( c ) , in.KeyID )
	if err != nil {
		err = closetRefusal( err )
		return
	}
	reply = &closetCommitReply{ Done: len( missing ) == 0 , Missing: []closetRef{} }
	for _ , place := range missing { reply.Missing = append( reply.Missing , closetRef{ place[ 0 ] , place[ 1 ] } ) }
	if reply.Done {
		handlers.audit( c , logs.KindAdmin , "closet key replaced" , fiber.Map{ "key_id": in.KeyID } )
		handlers.Changes.Tell( closetTopic )
	}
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
	reply.Clear , err = models.ClosetLaptopMustClear( handlers.store( c ) , in.Laptop )
	return
}
