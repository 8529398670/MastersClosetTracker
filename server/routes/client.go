package routes

import (
	sha512 "crypto/sha512"
	hex "encoding/hex"
	errors "errors"
	io "io"
	fs "io/fs"
	os "os"
	filepath "path/filepath"
	strings "strings"
	sync "sync"
	time "time"

	fiber "github.com/gofiber/fiber/v3"

	apidoc "github.com/8529398670/MastersClosetTracker/server/apidoc"
	db "github.com/8529398670/MastersClosetTracker/server/db"
	logs "github.com/8529398670/MastersClosetTracker/server/logs"
	models "github.com/8529398670/MastersClosetTracker/server/models"
	security "github.com/8529398670/MastersClosetTracker/server/security"
)

// The print helper: the program in cmd/client, which prints tickets on a
// closet laptop for the closet's pages in its browser. Nothing here is public.
// An admin makes an install token on Account (POST /api/client/install); the
// one-line command the page shows carries it, fetches the program from a
// terminal, which no browser's download checks see, and installs it. The
// installed helper spends that token on a helper token of its own
// (POST /api/client/register), which it keeps to update itself. Both kinds are
// models.ClientToken, sent in the X-Closet-Helper header, and believed by
// these routes only: a token copied off a laptop fetches the program and
// nothing else.
//
// The page puts the program's sha512 in that command, which installs only a
// download that has it.
//
// The programs are built apart from the server (scripts/build_client.sh) and
// put in a clients folder beside it.

// clientTokenHeader carries a print helper token.
const clientTokenHeader = "X-Closet-Helper"

// clientOS is one kind of computer a client is built for.
type clientOS struct {
	Key   string
	Label string
	File  string
}

// clientOSes is every kind of computer, in the order the version route lists
// them.
var clientOSes = []clientOS{
	{ Key: "windows" , Label: "Windows" , File: "closet-windows-amd64.exe" },
	{ Key: "macos-arm64" , Label: "Mac, Apple chip" , File: "closet-darwin-arm64" },
	{ Key: "macos-intel" , Label: "Mac, Intel chip" , File: "closet-darwin-amd64" },
	{ Key: "linux" , Label: "Linux" , File: "closet-linux-amd64" },
}

func findClientOS( key string ) ( found *clientOS ) {
	for index := range clientOSes {
		if clientOSes[ index ].Key == key { found = &clientOSes[ index ] }
	}
	return
}

// clientsDir is the folder the programs are in: Handlers.ClientsDir when set
// (tests), otherwise "clients" beside the server program.
func ( handlers *Handlers ) clientsDir() ( dir string ) {
	if handlers.ClientsDir != "" {
		dir = handlers.ClientsDir
		return
	}
	executable , err := os.Executable()
	if err != nil { executable = "." }
	dir = filepath.Join( filepath.Dir( executable ) , "clients" )
	return
}

// clientProgram reads a client's program. A missing file is the 503 the page
// words as "not available on this server".
func ( handlers *Handlers ) clientProgram( kind *clientOS ) ( program []byte , err error ) {
	program , read_err := os.ReadFile( filepath.Join( handlers.clientsDir() , kind.File ) )
	if read_err != nil {
		if errors.Is( read_err , fs.ErrNotExist ) {
			err = refuse( fiber.StatusServiceUnavailable , "client_missing" ).coded( "client_missing" )
			return
		}
		err = read_err
	}
	return
}

// clientHash is a program's sha512, kept until its size or time changes.
type clientHash struct {
	size int64
	mod  time.Time
	hash string
}

var (
	clientHashes      = map[string]clientHash{}
	clientHashesMutex sync.Mutex
)

// fileHash answers the sha512 of the file at path, in hex, or "" when it is
// not there.
func fileHash( path string ) ( hash string ) {
	info , err := os.Stat( path )
	if err != nil || info.Mode().IsRegular() == false { return }
	clientHashesMutex.Lock()
	cached , ok := clientHashes[ path ]
	clientHashesMutex.Unlock()
	if ok && cached.size == info.Size() && cached.mod.Equal( info.ModTime() ) {
		hash = cached.hash
		return
	}
	file , err := os.Open( path )
	if err != nil { return }
	defer file.Close()
	digest := sha512.New()
	if _ , err = io.Copy( digest , file ); err != nil { return }
	hash = hex.EncodeToString( digest.Sum( nil ) )
	clientHashesMutex.Lock()
	clientHashes[ path ] = clientHash{ size: info.Size() , mod: info.ModTime() , hash: hash }
	clientHashesMutex.Unlock()
	return
}

type clientOSRequest struct {
	OS string `json:"os,omitempty" query:"os" jsonschema_description:"Which computer: windows, macos-arm64, macos-intel or linux."`
}

// closetOrigin is the address the closet is reached at, as scheme://host[:port]
// with no path: server.public_url when set, otherwise what the links the
// server prints start with (config.ServerURL).
func ( handlers *Handlers ) closetOrigin() ( origin string ) {
	origin = strings.TrimRight( handlers.cfg().URL , "/" )
	return
}

// clientSessionRefusal is the 403 a session that signed itself in through an API key's
// link, or a view, gets: a download is a way in.
func ( handlers *Handlers ) clientSessionRefusal( c fiber.Ctx ) ( refused *refusal ) {
	refused = keyBornRefusal( c )
	return
}

type clientVersionReply struct {
	Version string            `json:"version" jsonschema_description:"The server's build version. A program older than it can update itself."`
	Files   map[string]string `json:"files" jsonschema_description:"sha512 in hex of each program this server has, by os."`
}

// clientVersion is what the program asks to learn whether it is current, and
// the Account screen for the hash its command checks.
//
// @route("GET /api/client/version", summary="The print helper's current version",
//     tag="Print helper", access=HELPER_TOKEN, use=[handlers.requireClientToken( true )], errors=(401,),
//     description="The server's version and the sha512 of each program it holds, so a helper can tell "
//         "whether to fetch a new one from /api/client/binary, and check what came. Needs a print helper "
//         "token in the X-Closet-Helper header, or an admin's browser session. 401 client_token_needed: neither.",
// )
func ( handlers *Handlers ) clientVersion( c fiber.Ctx , in *apidoc.None ) ( reply *clientVersionReply , err error ) {
	reply = &clientVersionReply{ Version: handlers.Version , Files: map[string]string{} }
	dir := handlers.clientsDir()
	for _ , kind := range clientOSes {
		if hash := fileHash( filepath.Join( dir , kind.File ) ); hash != "" { reply.Files[ kind.Key ] = hash }
	}
	return
}

// downloadClientBinary sends the program, to install or to update.
//
// @route("GET /api/client/binary", summary="The print helper's program",
//     tag="Print helper", access=HELPER_TOKEN, use=[handlers.requireClientToken( false )],
//     reply_type="application/octet-stream", errors=(400, 401, 503),
//     description="The program for one os, as the Account screen's install command fetches it and a helper "
//         "updating itself does. Needs a print helper token in the X-Closet-Helper header. "
//         "401 client_token_needed: none that works. 400 client_os_unknown: no such os. "
//         "503 client_missing: this server has no program for it.",
// )
func ( handlers *Handlers ) downloadClientBinary( c fiber.Ctx , in *clientOSRequest ) ( err error ) {
	kind := findClientOS( in.OS )
	if kind == nil {
		err = refuse( fiber.StatusBadRequest , "client_os_unknown" )
		return
	}
	program , err := handlers.clientProgram( kind )
	if err != nil { return }
	c.Set( fiber.HeaderContentType , "application/octet-stream" )
	c.Set( fiber.HeaderCacheControl , "no-store" )
	err = c.Send( program )
	return
}

// clientTokenNeeded is the one answer to a missing, unknown, spent, expired
// or revoked token: telling them apart would help someone guessing.
func clientTokenNeeded() ( refused *refusal ) {
	refused = refuse( fiber.StatusUnauthorized , "this needs a print helper token" ).coded( "client_token_needed" )
	return
}

// requireClientToken lets through a request carrying a live print helper
// token in X-Closet-Helper and, with sessions, an admin's own browser session
// (the Account page, for the hashes its command checks). An API key never
// passes: it is not a session, and the header is not the API key's.
func ( handlers *Handlers ) requireClientToken( sessions bool ) ( handler fiber.Handler ) {
	handler = func( c fiber.Ctx ) ( err error ) {
		if credential := strings.TrimSpace( c.Get( clientTokenHeader ) ); credential != "" {
			if models.LoadClientToken( handlers.store( c ) , credential ) == nil {
				err = clientTokenNeeded().send( c )
				return
			}
			err = c.Next()
			return
		}
		actor := security.ActorFrom( c )
		if sessions && actor != nil && actor.Session != nil && actor.APIKey == nil && actor.IsAdmin() && actor.Viewing() == false && actor.KeyBorn() == false {
			err = c.Next()
			return
		}
		err = clientTokenNeeded().send( c )
		return
	}
	return
}

type clientInstallReply struct {
	Token     string    `json:"token" jsonschema_description:"The install token, for the install command's X-Closet-Helper header and its install argument. Shown once."`
	ExpiresAt time.Time `json:"expires_at" jsonschema_description:"When it stops working. It also stops once a helper has registered with it."`
}

// mintClientInstall makes the token one install command carries.
//
// @route("POST /api/client/install", summary="Make a print helper install token",
//     tag="Print helper", access=SESSION_ONLY, role=ADMIN, status=201,
//     description="A token for one install command: it fetches the program, and the installed helper spends "
//         "it once on a helper token of its own (POST /api/client/register). It works for 15 minutes.",
// )
func ( handlers *Handlers ) mintClientInstall( c fiber.Ctx , in *apidoc.None ) ( reply *clientInstallReply , err error ) {
	if refused := handlers.clientSessionRefusal( c ); refused != nil {
		err = refused
		return
	}
	credential , token , err := models.MintClientInstall( handlers.store( c ) , security.UserFrom( c ).ID )
	if err != nil { return }
	handlers.audit( c , logs.KindAdmin , "print helper install token made" , fiber.Map{ "token_id": token.ID } )
	reply = &clientInstallReply{ Token: credential , ExpiresAt: *token.ExpiresAt }
	return
}

type clientRegisterRequest struct {
	Name     string `json:"name,omitempty" jsonschema:"maxLength=200" jsonschema_description:"The computer's name, for the list of helpers."`
	Replaces string `json:"replaces,omitempty" jsonschema:"maxLength=300" jsonschema_description:"The helper token of the copy this install replaces, which is revoked."`
}

type clientRegisterReply struct {
	Token string `json:"token" jsonschema_description:"The helper token, for X-Closet-Helper on every later request. Shown once."`
}

// registerClientHelper is the installed helper spending its install token.
// The install token in X-Closet-Helper is the whole check, made by
// RegisterClientHelper in the same transaction that spends it.
//
// @route("POST /api/client/register", summary="Register an installed print helper",
//     tag="Print helper", access=HELPER_TOKEN, errors=(401, 409),
//     description="Spends the install token in the X-Closet-Helper header, once, on a helper token that works "
//         "until an admin revokes it. 401 client_token_needed: no install token that works. "
//         "409 client_helper_limit: the closet has 200 helpers; revoke one.",
// )
func ( handlers *Handlers ) registerClientHelper( c fiber.Ctx , in *clientRegisterRequest ) ( reply *clientRegisterReply , err error ) {
	credential , helper , err := models.RegisterClientHelper( handlers.store( c ) , strings.TrimSpace( c.Get( clientTokenHeader ) ) , in.Name , in.Replaces )
	switch {
	case errors.Is( err , models.ErrClientTokenDead ):
		handlers.auditAs( c , logs.Anonymous() , logs.KindAuth , logs.LevelWarn , "print helper install token refused" , nil )
		err = clientTokenNeeded()
		return
	case errors.Is( err , models.ErrClientHelperLimit ):
		err = refuse( fiber.StatusConflict , err.Error() ).coded( "client_helper_limit" )
		return
	case err != nil:
		return
	}
	handlers.auditAs( c , logs.Anonymous() , logs.KindAuth , logs.LevelInfo , "print helper registered" , fiber.Map{ "helper_id": helper.ID , "name": helper.Name } )
	reply = &clientRegisterReply{ Token: credential }
	return
}

type clientHelperRow struct {
	ID            string     `json:"id"`
	Name          string     `json:"name"`
	CreatedBy     uint64     `json:"created_by"`
	CreatedByName string     `json:"created_by_name,omitempty" jsonschema_description:"Empty for an admin deleted since."`
	CreatedAt     time.Time  `json:"created_at"`
	LastUsedAt    *time.Time `json:"last_used_at,omitempty"`
	RevokedAt     *time.Time `json:"revoked_at,omitempty"`
}

type clientHelpersReply struct {
	Helpers []clientHelperRow `json:"helpers"`
}

// @route("GET /api/client/helpers", summary="The installed print helpers",
//     tag="Print helper", access=SESSION_ONLY, role=ADMIN,
//     description="Every helper token, newest first, revoked ones too for 30 days.",
// )
func ( handlers *Handlers ) listClientHelpers( c fiber.Ctx , in *apidoc.None ) ( reply *clientHelpersReply , err error ) {
	helpers , err := models.ListClientHelpers( handlers.store( c ) )
	if err != nil { return }
	names , err := handlers.displayNames( c )
	if err != nil { return }
	reply = &clientHelpersReply{ Helpers: []clientHelperRow{} }
	for _ , helper := range helpers {
		reply.Helpers = append( reply.Helpers , clientHelperRow{ ID: helper.ID , Name: helper.Name , CreatedBy: helper.CreatedBy , CreatedByName: names[ helper.CreatedBy ] , CreatedAt: helper.CreatedAt , LastUsedAt: helper.LastUsedAt , RevokedAt: helper.RevokedAt } )
	}
	return
}

type clientHelperPath struct {
	HelperID string `json:"helper_id" path:"helper_id" jsonschema_description:"The helper's id, from GET /api/client/helpers."`
}

type clientRevokeReply struct {
	Ok bool `json:"ok"`
}

// @route("POST /api/client/helpers/{helper_id}/revoke", summary="Revoke a print helper",
//     tag="Print helper", access=SESSION_ONLY, role=ADMIN, errors=(404,),
//     description="Its token stops working at once: it no longer updates, until it is installed again.",
// )
func ( handlers *Handlers ) revokeClientHelper( c fiber.Ctx , in *clientHelperPath ) ( reply *clientRevokeReply , err error ) {
	helper , err := models.RevokeClientHelper( handlers.store( c ) , in.HelperID )
	if errors.Is( err , db.ErrNotFound ) {
		err = refuse( fiber.StatusNotFound , "no such print helper" )
		return
	}
	if err != nil { return }
	handlers.audit( c , logs.KindAdmin , "print helper revoked" , fiber.Map{ "helper_id": helper.ID , "name": helper.Name } )
	reply = &clientRevokeReply{ Ok: true }
	return
}
