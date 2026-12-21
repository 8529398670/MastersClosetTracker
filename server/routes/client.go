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
)

// The print helper: the program in cmd/client, which prints tickets on a
// closet laptop for the closet's pages in its browser. The Account screen
// shows a one-line command that fetches it from a terminal, which no
// browser's download checks see, and installs it. It holds nothing secret and
// signs nothing in, so the program is public, as is the list of its hashes it
// updates itself by.
//
// The page puts the program's sha512 in that command, which installs only a
// download that has it.
//
// The programs are built apart from the server (scripts/build_client.sh) and
// put in a clients folder beside it.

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

// clientRefusal is the 403 a session that signed itself in through an API key's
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
//     tag="Sign-in", access=PUBLIC,
//     description="The server's version and the sha512 of each program it holds, so a client can tell "
//         "whether to fetch a new one from /api/client/binary, and check what came. Needs no sign-in.",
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
//     tag="Sign-in", access=PUBLIC, reply_type="application/octet-stream", errors=(400, 503),
//     description="The program for one os, as the Account screen's command fetches it and a helper "
//         "updating itself does. Needs no sign-in. 400 client_os_unknown: no such os. 503 client_missing: "
//         "this server has no program for it.",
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
