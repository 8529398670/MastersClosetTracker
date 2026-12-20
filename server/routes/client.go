package routes

import (
	bytes "bytes"
	zip "archive/zip"
	sha256 "crypto/sha256"
	hex "encoding/hex"
	json "encoding/json"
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
	logs "github.com/8529398670/MastersClosetTracker/server/logs"
	models "github.com/8529398670/MastersClosetTracker/server/models"
	security "github.com/8529398670/MastersClosetTracker/server/security"
)

// The laptop client: the program in cmd/client, which prints labels for the
// closet in a browser on the same computer. An account downloads it from the
// Account screen as a zip that already holds a one-time token (client.json),
// so the program signs itself in the first time it runs.
//
// The programs are built beside the server, in a clients folder. See
// models/client_enrollment.go for the token.

// clientOS is one kind of computer a client is built for.
type clientOS struct {
	Key     string
	Label   string
	File    string
	Program string
	// Installer is the name of the file the person opens, and Script what is
	// in it.
	Installer string
	Script    string
	Windows   bool
}

const (
	clientInstalledText = "The Masters Closet client is installed and running."

	clientWindowsScript = "@echo off\r\n" +
		"cd /d \"%~dp0\"\r\n" +
		"start \"\" /wait closet.exe install\r\n" +
		"if errorlevel 1 goto failed\r\n" +
		"echo " + clientInstalledText + "\r\n" +
		"pause\r\n" +
		"exit /b 0\r\n" +
		":failed\r\n" +
		"echo It could not be installed. The end of its log says why:\r\n" +
		"echo.\r\n" +
		"powershell -NoProfile -Command \"Get-Content -Tail 5 (Join-Path $env:LOCALAPPDATA 'MastersCloset\\client.log')\"\r\n" +
		"pause\r\n" +
		"exit /b 1\r\n"

	clientUnixScript = "#!/bin/bash\n" +
		"cd \"$( dirname \"$0\" )\"\n" +
		"if ./closet install; then\n" +
		"  echo \"" + clientInstalledText + "\"\n" +
		"else\n" +
		"  echo \"It could not be installed: see above.\"\n" +
		"fi\n"
)

// clientOSes is every kind of computer, in the order the version route lists
// them.
var clientOSes = []clientOS{
	{ Key: "windows" , Label: "Windows" , File: "closet-windows-amd64.exe" , Program: "closet.exe" , Installer: "Install Masters Closet.bat" , Script: clientWindowsScript , Windows: true },
	{ Key: "macos-arm64" , Label: "Mac, Apple chip" , File: "closet-darwin-arm64" , Program: "closet" , Installer: "Install Masters Closet.command" , Script: clientUnixScript },
	{ Key: "macos-intel" , Label: "Mac, Intel chip" , File: "closet-darwin-amd64" , Program: "closet" , Installer: "Install Masters Closet.command" , Script: clientUnixScript },
	{ Key: "linux" , Label: "Linux" , File: "closet-linux-amd64" , Program: "closet" , Installer: "install.sh" , Script: clientUnixScript },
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

// clientConfig is client.json, inside the download.
type clientConfig struct {
	Closet string `json:"closet"`
	Enroll string `json:"enroll"`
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

// downloadClient answers a zip with the program, its installer, and a token
// that signs it in as the caller.
//
// @route("GET /api/client/download", summary="Download the laptop client",
//     tag="Account", access=SESSION_ONLY, feature="closet", reply_type="application/zip", errors=(400, 503),
//     description="A zip for one kind of computer (os: windows, macos-arm64, macos-intel or linux) with a "
//         "folder Masters Closet holding the program, an installer to open, and client.json: this closet's "
//         "address and a token that works once, for 7 days, and signs the program in as you. 400 "
//         "client_os_unknown: no such os. 503 client_missing: this server has no program for it.",
// )
func ( handlers *Handlers ) downloadClient( c fiber.Ctx , in *clientOSRequest ) ( err error ) {
	if refused := handlers.clientSessionRefusal( c ); refused != nil {
		err = refused
		return
	}
	kind := findClientOS( in.OS )
	if kind == nil {
		err = refuse( fiber.StatusBadRequest , "client_os_unknown" )
		return
	}
	program , err := handlers.clientProgram( kind )
	if err != nil { return }
	user := security.UserFrom( c )
	credential , _ , err := models.IssueClientEnrollment( handlers.store( c ) , user.ID , kind.Key , models.ClientEnrollmentTTL )
	if err != nil { return }
	settings , err := json.MarshalIndent( clientConfig{ Closet: handlers.closetOrigin() , Enroll: credential } , "" , "  " )
	if err != nil { return }

	var archive bytes.Buffer
	writer := zip.NewWriter( &archive )
	add := func( name string , mode fs.FileMode , content []byte ) ( add_err error ) {
		header := &zip.FileHeader{ Name: "Masters Closet/" + name , Method: zip.Deflate , Modified: time.Now() }
		header.SetMode( mode )
		file , add_err := writer.CreateHeader( header )
		if add_err != nil { return }
		_ , add_err = file.Write( content )
		return
	}
	if err = add( kind.Program , 0755 , program ); err != nil { return }
	script_mode := fs.FileMode( 0755 )
	if kind.Windows { script_mode = 0644 }
	if err = add( kind.Installer , script_mode , []byte( kind.Script ) ); err != nil { return }
	if err = add( "client.json" , 0600 , append( settings , '\n' ) ); err != nil { return }
	if err = writer.Close(); err != nil { return }

	handlers.audit( c , logs.KindAuth , "laptop client downloaded" , fiber.Map{ "user_id": user.ID , "name": user.DisplayName , "os": kind.Key } )
	c.Set( fiber.HeaderContentType , "application/zip" )
	c.Set( fiber.HeaderContentDisposition , `attachment; filename="Masters Closet (` + kind.Label + `).zip"` )
	c.Set( fiber.HeaderCacheControl , "no-store" )
	err = c.Send( archive.Bytes() )
	return
}

type enrollClientRequest struct {
	Token string `json:"token,omitempty" jsonschema_description:"The enroll value from client.json."`
	Name  string `json:"name,omitempty" jsonschema_description:"The computer's name, shown on your devices list. Cut to 60 characters."`
}

// enrollClient is the program signing itself in with the token its download
// carried. Not a browser's call, so there is no csrf token and no same-origin
// rule; the token is the credential, and tries are counted against the
// sign-in budget (middleware.signInPaths).
//
// @route("POST /api/client/enroll", summary="Sign a downloaded laptop client in",
//     tag="Sign-in", access=PUBLIC, errors=(403,),
//     description="Spends the one-time token from the download's client.json and answers with a session "
//         "cookie for the account that downloaded it, named Laptop client (name) on its devices list. "
//         "403 client_enroll_invalid for every way the token can fail.",
// )
func ( handlers *Handlers ) enrollClient( c fiber.Ctx , in *enrollClientRequest ) ( reply *okReply , err error ) {
	user_id , credential , redeem_err := models.RedeemClientEnrollment( handlers.store( c ) , strings.TrimSpace( in.Token ) , in.Name )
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
	Enrollments []models.ClientEnrollmentInfo `json:"enrollments" jsonschema_description:"Downloads that have not signed in yet and have not expired, newest first."`
}

type clientEnrollmentPath struct {
	ID string `json:"enrollment_id" path:"enrollment_id" jsonschema:"minLength=1,maxLength=64" jsonschema_description:"The enrollment's id, from GET /api/client/enrollments." error:"invalid enrollment id"`
}

// listClientEnrollments is the caller's own downloads that are waiting to be
// used.
//
// @route("GET /api/client/enrollments", summary="Your laptop client downloads not yet signed in",
//     tag="Account", access=SESSION_ONLY, feature="closet",
// )
func ( handlers *Handlers ) listClientEnrollments( c fiber.Ctx , in *apidoc.None ) ( reply *clientEnrollmentsReply , err error ) {
	list , err := models.ListClientEnrollments( handlers.store( c ) , security.UserFrom( c ).ID )
	if err != nil { return }
	reply = &clientEnrollmentsReply{ Enrollments: list }
	return
}

// revokeClientEnrollment cancels one of the caller's own downloads, so the
// copy of the program that holds its token can no longer sign in.
//
// @route("DELETE /api/client/enrollments/{enrollment_id}", summary="Cancel a laptop client download",
//     tag="Account", access=SESSION_ONLY, feature="closet", errors=(404,),
//     description="The token in that download stops working. A client that already signed in stays signed in: "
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
	handlers.audit( c , logs.KindAuth , "laptop client download cancelled" , fiber.Map{ "user_id": user.ID , "enrollment_id": in.ID } )
	reply = &okReply{ Ok: true }
	return
}
