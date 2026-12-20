package routes

import (
	sha256 "crypto/sha256"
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

	clientstamp "github.com/8529398670/MastersClosetTracker/server/clientstamp"
	apidoc "github.com/8529398670/MastersClosetTracker/server/apidoc"
	logs "github.com/8529398670/MastersClosetTracker/server/logs"
	models "github.com/8529398670/MastersClosetTracker/server/models"
	security "github.com/8529398670/MastersClosetTracker/server/security"
)

// The laptop client: the program in cmd/client, which prints labels for the
// closet in a browser on the same computer. The Account screen makes a
// one-line command and a 4-digit PIN (createClientLink). The command fetches
// the program from a terminal, which no browser's download checks see, and
// the copy it gets has this closet's address and a token written into its end
// (fetchClient, server/clientstamp). Installed, the program opens the closet in
// the browser, which asks for the PIN: the token signs nothing in without it.
//
// The programs are built beside the server, in a clients folder. See
// models/client_enrollment.go for the link, the token and the PIN.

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

// clientHash is a program's sha256, kept until its size or time changes.
type clientHash struct {
	size int64
	mod  time.Time
	hash string
}

var (
	clientHashes      = map[string]clientHash{}
	clientHashesMutex sync.Mutex
)

// fileHash answers the sha256 of the file at path, in hex, or "" when it is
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
	digest := sha256.New()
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

// clientRefusal is the 403 a session that signed itself in through an API key's
// link, or a view, gets: a download is a way in.
func ( handlers *Handlers ) clientSessionRefusal( c fiber.Ctx ) ( refused *refusal ) {
	refused = keyBornRefusal( c )
	return
}

type clientLinkReply struct {
	URL       string    `json:"url" jsonschema_description:"Where the command fetches the program from, once, within an hour."`
	PIN       string    `json:"pin" jsonschema_description:"The 4 digits to type in the browser on that laptop once it is installed."`
	OS        string    `json:"os" jsonschema_description:"Which computer the program is for."`
	ExpiresAt time.Time `json:"expires_at" jsonschema_description:"When the PIN stops working, if the laptop has not signed in by then."`
}

// createClientLink makes the link a laptop's command fetches the program from,
// and the PIN that signs it in.
//
// @route("POST /api/client/link", summary="Set up a laptop client",
//     tag="Account", access=SESSION_ONLY, feature="closet", errors=(400, 503),
//     description="Answers a link that fetches the program for one kind of computer (os: windows, "
//         "macos-arm64, macos-intel or linux) once, within an hour, and a 4-digit PIN. The copy fetched "
//         "carries this closet's address and a token; installed, it signs in as you once the PIN is typed "
//         "in the browser on that laptop, within 7 days. 5 wrong PINs spend it. 400 client_os_unknown: no "
//         "such os. 503 client_missing: this server has no program for it.",
// )
func ( handlers *Handlers ) createClientLink( c fiber.Ctx , in *clientOSRequest ) ( reply *clientLinkReply , err error ) {
	if refused := handlers.clientSessionRefusal( c ); refused != nil {
		err = refused
		return
	}
	kind := findClientOS( in.OS )
	if kind == nil {
		err = refuse( fiber.StatusBadRequest , "client_os_unknown" )
		return
	}
	if _ , err = handlers.clientProgram( kind ); err != nil { return }
	user := security.UserFrom( c )
	link , pin , info , err := models.IssueClientEnrollment( handlers.store( c ) , user.ID , kind.Key , models.ClientEnrollmentTTL )
	if err != nil { return }
	handlers.audit( c , logs.KindAuth , "laptop client set up" , fiber.Map{ "user_id": user.ID , "name": user.DisplayName , "os": kind.Key , "enrollment_id": info.ID } )
	reply = &clientLinkReply{ URL: handlers.closetOrigin() + "/api/client/get/" + link , PIN: pin , OS: kind.Key , ExpiresAt: info.ExpiresAt }
	return
}

type clientFetchPath struct {
	Link string `json:"link" path:"link" jsonschema:"minLength=1,maxLength=200" jsonschema_description:"The link from POST /api/client/link." error:"invalid link"`
}

// fetchClient answers the program with this closet's address and a token
// written into its end. The link works once. Counted against the sign-in
// budget, like the token (middleware.signInPaths).
//
// @route("GET /api/client/get/{link}", summary="Fetch a laptop client",
//     tag="Sign-in", access=PUBLIC, reply_type="application/octet-stream", errors=(403, 503),
//     description="The program the link from POST /api/client/link was made for, carrying this closet's "
//         "address and a token that signs it in with the PIN. Works once, within an hour. 403 "
//         "client_enroll_invalid for every way the link can fail.",
// )
func ( handlers *Handlers ) fetchClient( c fiber.Ctx , in *clientFetchPath ) ( err error ) {
	store := handlers.store( c )
	// The program first, so a server without it spends no link.
	id , _ , _ := strings.Cut( in.Link , "." )
	os_key := models.ClientEnrollmentOS( store , id )
	kind := findClientOS( os_key )
	if kind == nil {
		err = handlers.clientFetchRefused( c )
		return
	}
	program , err := handlers.clientProgram( kind )
	if err != nil { return }
	token , _ , fetch_err := models.FetchClientEnrollment( store , in.Link )
	if fetch_err != nil {
		if errors.Is( fetch_err , models.ErrClientEnrollmentInvalid ) {
			err = handlers.clientFetchRefused( c )
			return
		}
		err = fetch_err
		return
	}
	stamped , err := clientstamp.Write( program , clientstamp.Stamp{ Closet: handlers.closetOrigin() , Enroll: token } )
	if err != nil { return }
	handlers.auditAs( c , logs.Anonymous() , logs.KindAuth , logs.LevelInfo , "laptop client fetched" , fiber.Map{ "enrollment_id": id , "os": kind.Key } )
	c.Set( fiber.HeaderContentType , "application/octet-stream" )
	c.Set( fiber.HeaderCacheControl , "no-store" )
	err = c.Send( stamped )
	return
}

func ( handlers *Handlers ) clientFetchRefused( c fiber.Ctx ) ( err error ) {
	handlers.auditAs( c , logs.Anonymous() , logs.KindAuth , logs.LevelWarn , "laptop client fetch refused" , nil )
	err = refuse( fiber.StatusForbidden , "client_enroll_invalid" )
	return
}

type enrollClientRequest struct {
	Token string `json:"token,omitempty" jsonschema_description:"The token written into the fetched program."`
	PIN   string `json:"pin,omitempty" jsonschema_description:"The 4 digits the Account screen showed."`
	Name  string `json:"name,omitempty" jsonschema_description:"The computer's name, shown on your devices list. Cut to 60 characters."`
}

// enrollClient is the program signing itself in with the token its copy
// carried and the PIN typed in the browser. Not a browser's call, so there is no csrf token and no same-origin
// rule; the token is the credential, and tries are counted against the
// sign-in budget (middleware.signInPaths).
//
// @route("POST /api/client/enroll", summary="Sign a laptop client in",
//     tag="Sign-in", access=PUBLIC, errors=(403,),
//     description="Spends the token written into the fetched program, with its PIN, and answers with a "
//         "session cookie for the account that set it up, named Laptop client (name) on its devices list. "
//         "403 client_enroll_pin_wrong: a wrong PIN, with tries_left; the last wrong one spends the token. "
//         "403 client_enroll_invalid for every other way it can fail.",
// )
func ( handlers *Handlers ) enrollClient( c fiber.Ctx , in *enrollClientRequest ) ( reply *okReply , err error ) {
	user_id , credential , left , redeem_err := models.RedeemClientEnrollment( handlers.store( c ) , strings.TrimSpace( in.Token ) , strings.TrimSpace( in.PIN ) , in.Name )
	if errors.Is( redeem_err , models.ErrClientEnrollmentPin ) {
		handlers.auditAs( c , logs.Anonymous() , logs.KindAuth , logs.LevelWarn , "laptop client PIN wrong" , fiber.Map{ "tries_left": left } )
		err = refuse( fiber.StatusForbidden , "client_enroll_pin_wrong" , fiber.Map{ "tries_left": left } )
		return
	}
	if redeem_err != nil {
		if errors.Is( redeem_err , models.ErrClientEnrollmentInvalid ) {
			handlers.auditAs( c , logs.Anonymous() , logs.KindAuth , logs.LevelWarn , "laptop client enrollment refused" , nil )
			err = refuse( fiber.StatusForbidden , "client_enroll_invalid" )
			return
		}
		err = redeem_err
		return
	}
	// The laptop's sign-in is permanent: it ends when it is revoked.
	if err = handlers.Guard.SetSessionCookieFor( c , credential , models.PermanentSessionLife ); err != nil { return }
	models.RecordSessionDevice( handlers.store( c ) , credential , c.IP() , logs.Truncate( c.Get( fiber.HeaderUserAgent ) , models.SessionUserAgentMax ) )
	handlers.auditAs( c , handlers.logUser( c , user_id , security.MethodSession ) , logs.KindAuth , logs.LevelInfo , "laptop client enrolled" , fiber.Map{ "name": models.ClientSessionLabel( in.Name ) } )
	reply = &okReply{ Ok: true }
	return
}

type clientVersionReply struct {
	Version string            `json:"version" jsonschema_description:"The server's build version. A program older than it can update itself."`
	Files   map[string]string `json:"files" jsonschema_description:"sha256 in hex of each program this server has, by os."`
}

// clientVersion is what the program asks to learn whether it is current.
//
// @route("GET /api/client/version", summary="The laptop client's current version",
//     tag="Sign-in", access=PUBLIC,
//     description="The server's version and the sha256 of each program it holds, so a client can tell "
//         "whether to fetch a new one from /api/client/binary. Needs no sign-in.",
// )
func ( handlers *Handlers ) clientVersion( c fiber.Ctx , in *apidoc.None ) ( reply *clientVersionReply , err error ) {
	reply = &clientVersionReply{ Version: handlers.Version , Files: map[string]string{} }
	dir := handlers.clientsDir()
	for _ , kind := range clientOSes {
		if hash := fileHash( filepath.Join( dir , kind.File ) ); hash != "" { reply.Files[ kind.Key ] = hash }
	}
	return
}

// downloadClientBinary sends the program alone, for a client updating itself.
//
// @route("GET /api/client/binary", summary="The laptop client's program",
//     tag="Account", access=SESSION_ONLY, feature="closet", reply_type="application/octet-stream", errors=(400, 503),
//     description="The raw program for one os, for a client that is signed in to replace itself. 400 "
//         "client_os_unknown: no such os. 503 client_missing: this server has no program for it.",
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

type clientEnrollmentsReply struct {
	Enrollments []models.ClientEnrollmentInfo `json:"enrollments" jsonschema_description:"Laptops being set up that have not signed in yet and have not expired, newest first."`
}

type clientEnrollmentPath struct {
	ID string `json:"enrollment_id" path:"enrollment_id" jsonschema:"minLength=1,maxLength=64" jsonschema_description:"The enrollment's id, from GET /api/client/enrollments." error:"invalid enrollment id"`
}

// listClientEnrollments is the caller's own laptops being set up.
//
// @route("GET /api/client/enrollments", summary="Your laptop clients not yet signed in",
//     tag="Account", access=SESSION_ONLY, feature="closet",
// )
func ( handlers *Handlers ) listClientEnrollments( c fiber.Ctx , in *apidoc.None ) ( reply *clientEnrollmentsReply , err error ) {
	list , err := models.ListClientEnrollments( handlers.store( c ) , security.UserFrom( c ).ID )
	if err != nil { return }
	reply = &clientEnrollmentsReply{ Enrollments: list }
	return
}

// revokeClientEnrollment cancels one of the caller's own laptops being set
// up, so the copy of the program that holds its token can no longer sign in.
//
// @route("DELETE /api/client/enrollments/{enrollment_id}", summary="Cancel a laptop client being set up",
//     tag="Account", access=SESSION_ONLY, feature="closet", errors=(404,),
//     description="Its link and its token stop working. A client that already signed in stays signed in: "
//         "sign it out from your devices.",
// )
func ( handlers *Handlers ) revokeClientEnrollment( c fiber.Ctx , in *clientEnrollmentPath ) ( reply *okReply , err error ) {
	user := security.UserFrom( c )
	if revoke_err := models.RevokeClientEnrollment( handlers.store( c ) , user.ID , in.ID ); revoke_err != nil {
		if errors.Is( revoke_err , models.ErrClientEnrollmentNotFound ) {
			err = refuse( fiber.StatusNotFound , "client_enrollment_gone" )
			return
		}
		err = revoke_err
		return
	}
	handlers.audit( c , logs.KindAuth , "laptop client set-up cancelled" , fiber.Map{ "user_id": user.ID , "enrollment_id": in.ID } )
	reply = &okReply{ Ok: true }
	return
}
