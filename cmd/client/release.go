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
	mime "mime"
	http "net/http"
	os "os"
	path "path"
	filepath "path/filepath"
	regexp "regexp"
	slices "slices"
	strings "strings"
	sync "sync"
	time "time"
)

// The closet's pages, kept on this computer. The server lists a release in
// /sw.js: every file a page loads with its hash, and a name made from all of
// them (server/routes/service_worker.go). A release is used only once every
// file of it is here and matches its hash, so a page never mixes two, and
// opening it needs no network.
//
//	release/files/<sha256>       each file, by its content
//	release/<name>.json          a release: which file is which
//	release/current              the name of the one in use

// release is one release's manifest.
type release struct {
	Name    string            `json:"name"`
	Files   map[string]string `json:"files"`
	Types   map[string]string `json:"types"`
	Screens []string          `json:"screens"`
	// Index is index.html's hash, and Headers what the server sent with it:
	// its security policy above all.
	Index   string            `json:"index"`
	Headers map[string]string `json:"headers"`
}

// pageHeaders are the page's own headers that are kept and sent again.
var pageHeaders = []string{
	"Content-Security-Policy" , "Permissions-Policy" , "Referrer-Policy" , "X-Frame-Options" , "X-Content-Type-Options" ,
	"Cross-Origin-Opener-Policy" , "Cross-Origin-Resource-Policy" , "Cross-Origin-Embedder-Policy" , "Origin-Agent-Cluster" , "X-Closet-Release" ,
}

var workerList = regexp.MustCompile( `(?s)const RELEASE = "([0-9a-f]+)";\s*const FILES = (\{.*?\});\s*const SCREENS = (\[.*?\]);` )

// maxFile bounds one file of a release.
const maxFile = 32 << 20

type releases struct {
	folder string
	origin string
	web    *http.Client

	mu      sync.RWMutex
	current *release

	// One refresh at a time; others wait for it and share its answer.
	refreshing sync.Mutex
}

func openReleases( folder string , origin string , web *http.Client ) ( kept *releases ) {
	kept = &releases{ folder: filepath.Join( folder , "release" ) , origin: origin , web: web }
	if err := os.MkdirAll( filepath.Join( kept.folder , "files" ) , 0o700 ); err != nil { log.Printf( "release: %v" , err ) }
	name , err := os.ReadFile( filepath.Join( kept.folder , "current" ) )
	if err != nil { return }
	found , err := kept.manifest( strings.TrimSpace( string( name ) ) )
	if err != nil {
		log.Printf( "release: %v" , err )
		return
	}
	kept.current = found
	return
}

func ( kept *releases ) manifest( name string ) ( found *release , err error ) {
	if regexp.MustCompile( `^[0-9a-f]+$` ).MatchString( name ) == false {
		err = fmt.Errorf( "no release %q" , name )
		return
	}
	content , err := os.ReadFile( filepath.Join( kept.folder , name + ".json" ) )
	if err != nil { return }
	found = &release{}
	err = json.Unmarshal( content , found )
	return
}

func ( kept *releases ) now() ( found *release ) {
	kept.mu.RLock()
	found = kept.current
	kept.mu.RUnlock()
	return
}

func ( kept *releases ) file( hash string ) ( where string ) {
	where = filepath.Join( kept.folder , "files" , hash )
	return
}

// has says whether a file is here whole.
func ( kept *releases ) has( hash string ) ( ok bool ) {
	content , err := os.ReadFile( kept.file( hash ) )
	ok = err == nil && hashOfBytes( content ) == hash
	return
}

func hashOfBytes( content []byte ) ( hash string ) {
	sum := sha256.Sum256( content )
	hash = hex.EncodeToString( sum[ : ] )
	return
}

// get fetches one address of the closet's server.
func ( kept *releases ) get( ctx context.Context , where string ) ( content []byte , header http.Header , err error ) {
	request , err := http.NewRequestWithContext( ctx , http.MethodGet , kept.origin + where , nil )
	if err != nil { return }
	response , err := kept.web.Do( request )
	if err != nil { return }
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		err = fmt.Errorf( "%s: %s" , where , response.Status )
		return
	}
	content , err = io.ReadAll( io.LimitReader( response.Body , maxFile + 1 ) )
	if err == nil && len( content ) > maxFile { err = fmt.Errorf( "%s is too big" , where ) }
	header = response.Header
	return
}

// keep writes a file under its hash.
func ( kept *releases ) keep( content []byte ) ( hash string , err error ) {
	hash = hashOfBytes( content )
	if kept.has( hash ) { return }
	where := kept.file( hash )
	if err = os.WriteFile( where + ".new" , content , 0o600 ); err != nil { return }
	err = os.Rename( where + ".new" , where )
	return
}

// refresh gets the server's newest release, if this is not it yet. ready is
// true when the one in use is the newest.
func ( kept *releases ) refresh( ctx context.Context ) ( ready bool , err error ) {
	kept.refreshing.Lock()
	defer kept.refreshing.Unlock()
	listing , _ , err := kept.get( ctx , "/sw.js" )
	if err != nil { return }
	found := workerList.FindSubmatch( listing )
	if found == nil {
		err = errors.New( "the server's /sw.js lists no release" )
		return
	}
	next := &release{ Name: string( found[ 1 ] ) , Types: map[string]string{} , Headers: map[string]string{} }
	if err = json.Unmarshal( found[ 2 ] , &next.Files ); err != nil { return }
	if err = json.Unmarshal( found[ 3 ] , &next.Screens ); err != nil { return }
	if now := kept.now(); now != nil && now.Name == next.Name {
		ready = true
		return
	}
	var previous *release
	if previous = kept.now(); previous == nil { previous = &release{} }
	for where , hash := range next.Files {
		if strings.HasPrefix( where , "/" ) == false || strings.Contains( where , ".." ) {
			err = fmt.Errorf( "the release lists %q" , where )
			return
		}
		next.Types[ where ] = previous.Types[ where ]
		if kept.has( hash ) && next.Types[ where ] != "" { continue }
		content , header , get_err := kept.get( ctx , where )
		if get_err != nil {
			err = get_err
			return
		}
		// The server may have moved on to a newer release meanwhile: this one
		// is then never used, and the next refresh gets that one.
		if hashOfBytes( content ) != hash {
			err = fmt.Errorf( "%s changed while the release was being kept" , where )
			return
		}
		if _ , err = kept.keep( content ); err != nil { return }
		next.Types[ where ] = typeOf( where , header )
	}
	index , header , err := kept.get( ctx , "/" )
	if err != nil { return }
	if got := header.Get( "X-Closet-Release" ); got != next.Name {
		err = fmt.Errorf( "the page is from release %q, not %q" , got , next.Name )
		return
	}
	if next.Index , err = kept.keep( index ); err != nil { return }
	for _ , name := range pageHeaders {
		if value := header.Get( name ); value != "" { next.Headers[ name ] = value }
	}
	content , err := json.MarshalIndent( next , "" , "  " )
	if err != nil { return }
	if err = os.WriteFile( filepath.Join( kept.folder , next.Name + ".json" ) , content , 0o600 ); err != nil { return }
	current := filepath.Join( kept.folder , "current" )
	if err = os.WriteFile( current + ".new" , []byte( next.Name + "\n" ) , 0o600 ); err != nil { return }
	if err = os.Rename( current + ".new" , current ); err != nil { return }
	kept.mu.Lock()
	kept.current = next
	kept.mu.Unlock()
	log.Printf( "release %s is here" , next.Name )
	kept.prune( next , previous )
	ready = true
	return
}

// prune keeps the files of the two newest releases and nothing else.
func ( kept *releases ) prune( keep ...*release ) {
	wanted := map[string]bool{}
	names := map[string]bool{}
	for _ , each := range keep {
		names[ each.Name + ".json" ] = true
		wanted[ each.Index ] = true
		for _ , hash := range each.Files { wanted[ hash ] = true }
	}
	if entries , err := os.ReadDir( filepath.Join( kept.folder , "files" ) ); err == nil {
		for _ , entry := range entries {
			if wanted[ entry.Name() ] == false { os.Remove( kept.file( entry.Name() ) ) }
		}
	}
	if entries , err := os.ReadDir( kept.folder ); err == nil {
		for _ , entry := range entries {
			if strings.HasSuffix( entry.Name() , ".json" ) && names[ entry.Name() ] == false { os.Remove( filepath.Join( kept.folder , entry.Name() ) ) }
		}
	}
}

func typeOf( where string , header http.Header ) ( kind string ) {
	if kind = header.Get( "Content-Type" ); kind != "" { return }
	if kind = mime.TypeByExtension( path.Ext( where ) ); kind == "" { kind = "application/octet-stream" }
	return
}

// keepUp refreshes now and then, and when asked to.
func ( kept *releases ) keepUp( ctx context.Context , nudge <-chan struct{} ) {
	every := time.NewTicker( 10 * time.Minute )
	defer every.Stop()
	for {
		if _ , err := kept.refresh( ctx ); err != nil && ctx.Err() == nil { log.Printf( "release: %v" , err ) }
		select {
		case <-ctx.Done(): return
		case <-every.C:
		case <-nudge:
		}
	}
}

// serve answers from the release in use: a file it lists, or the page for
// any screen. found is false when it has nothing for this request.
func ( kept *releases ) serve( w http.ResponseWriter , r *http.Request ) ( found bool ) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead { return }
	now := kept.now()
	if now == nil { return }
	where := r.URL.Path
	hash , listed := now.Files[ where ]
	kind := now.Types[ where ]
	if listed == false {
		// A screen: any address of the app's own that is not a file or a
		// call to the server.
		if strings.HasPrefix( where , "/api/" ) || path.Ext( where ) != "" { return }
		hash , kind = now.Index , "text/html; charset=utf-8"
		for name , value := range now.Headers { w.Header().Set( name , value ) }
	}
	content , err := os.ReadFile( kept.file( hash ) )
	if err != nil {
		log.Printf( "release: %v" , err )
		return
	}
	found = true
	header := w.Header()
	header.Set( "Content-Type" , kind )
	header.Set( "Cache-Control" , "no-cache" )
	header.Set( "X-Content-Type-Options" , "nosniff" )
	tag := `"` + hash[ : 16 ] + `"`
	header.Set( "ETag" , tag )
	if slices.Contains( strings.Split( strings.ReplaceAll( r.Header.Get( "If-None-Match" ) , " " , "" ) , "," ) , tag ) {
		w.WriteHeader( http.StatusNotModified )
		return
	}
	if r.Method == http.MethodHead { return }
	_ , _ = w.Write( content )
	return
}
