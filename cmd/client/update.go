package main

import (
	context "context"
	sha256 "crypto/sha256"
	hex "encoding/hex"
	json "encoding/json"
	errors "errors"
	fmt "fmt"
	io "io"
	log "log"
	http "net/http"
	os "os"
	filepath "path/filepath"
	runtime "runtime"
	time "time"
)

// The client keeps itself the same build as its closet: the server lists the
// hash of each kind of it at /api/client/version.

// errUpdated ends serve once a newer copy is in place, to start that one.
var errUpdated = errors.New( "updated" )

// maxProgram is more than any build of it.
const maxProgram = 64 << 20

// osKey is this build's name in the closet's list.
func osKey() ( key string ) {
	key = map[string]string{ "windows/amd64": "windows" , "darwin/arm64": "macos-arm64" , "darwin/amd64": "macos-intel" , "linux/amd64": "linux" }[ runtime.GOOS + "/" + runtime.GOARCH ]
	return
}

// keepCurrent looks for a newer build soon after it starts, then hourly.
func ( helper *helper ) keepCurrent( ctx context.Context , client *http.Client , jar *session ) {
	wait := 2 * time.Minute
	for {
		select {
		case <-ctx.Done(): return
		case <-time.After( wait ):
		}
		wait = time.Hour
		updated , err := helper.update( ctx , client , jar )
		if err != nil { log.Printf( "update: %v" , err ) }
		if updated {
			helper.updated = true
			helper.stop()
			return
		}
	}
}

// update puts the closet's build of this program in place of this one, when
// it has another. Only the installed copy updates itself.
func ( helper *helper ) update( ctx context.Context , client *http.Client , jar *session ) ( updated bool , err error ) {
	key := osKey()
	if version == "dev" || key == "" { return }
	path := program( helper.folder )
	running , err := os.Executable()
	if err != nil { return }
	if same , _ := filepath.EvalSymlinks( running ); same != "" { running = same }
	if installed , _ := filepath.EvalSymlinks( path ); installed != running { return }
	var listed struct {
		Version string            `json:"version"`
		Files   map[string]string `json:"files"`
	}
	if err = helper.fetch( ctx , client , nil , "/api/client/version" , func( body io.Reader ) error { return json.NewDecoder( io.LimitReader( body , 64 << 10 ) ).Decode( &listed ) } ); err != nil { return }
	// The closet's build is told by its hash, not its version: the programs
	// are built apart from the server (gitPushUpdate.sh) and carry their own.
	want := listed.Files[ key ]
	if want == "" { return }
	if have , read_err := os.ReadFile( path ); read_err == nil {
		sum := sha256.Sum256( have )
		if hex.EncodeToString( sum[ : ] ) == want { return }
	}
	var content []byte
	if err = helper.fetch( ctx , client , jar , "/api/client/binary?os=" + key , func( body io.Reader ) ( failed error ) {
		content , failed = io.ReadAll( io.LimitReader( body , maxProgram ) )
		return
	} ); err != nil { return }
	sum := sha256.Sum256( content )
	if hex.EncodeToString( sum[ : ] ) != want {
		err = fmt.Errorf( "the build of %s that came is not the one listed" , listed.Version )
		return
	}
	if err = os.WriteFile( path + ".new" , content , 0o700 ); err != nil { return }
	// Windows lets a running program be renamed, not replaced.
	if runtime.GOOS == "windows" {
		_ = os.Remove( path + ".old" )
		if err = os.Rename( path , path + ".old" ); err != nil { return }
	}
	if err = os.Rename( path + ".new" , path ); err != nil { return }
	log.Printf( "updated from %s to %s" , version , listed.Version )
	updated = true
	return
}

// fetch asks the closet's server, with the laptop's sign-in when jar is given.
func ( helper *helper ) fetch( ctx context.Context , client *http.Client , jar *session , path string , read func( io.Reader ) error ) ( err error ) {
	request , err := http.NewRequestWithContext( ctx , http.MethodGet , helper.closet + path , nil )
	if err != nil { return }
	if jar != nil { jar.attach( request ) }
	response , err := client.Do( request )
	if err != nil { return }
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		err = fmt.Errorf( "%s: %s" , path , response.Status )
		return
	}
	err = read( response.Body )
	return
}

