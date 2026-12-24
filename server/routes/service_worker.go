package routes

import (
	sha256 "crypto/sha256"
	hex "encoding/hex"
	json "encoding/json"
	fs "io/fs"
	regexp "regexp"
	slices "slices"
	strings "strings"

	fiber "github.com/gofiber/fiber/v3"

	brand "github.com/8529398670/MastersClosetTracker/server/brand"
)

// The service worker that lets the page open without a network. Its code is
// static/service_worker.js; what is put in front of it here is the list of
// files a page loads, each with its hash, and a name made from all of them.
// index.html carries the same name in X-Closet-Release, so the worker can
// tell which release a page is from and never mixes two.

const releaseHeader = "X-Closet-Release"

// What index.html loads, and what those files load in turn.
var pageFile = regexp.MustCompile( `(?:src|href)="(/[^"]+\.(?:js|css|svg|ico|png|webmanifest))"` )

var pageExtras = []string{ "/vendor/sodium.js" , "/vendor/fonts/bootstrap-icons.woff2" , "/img/verified.png" , "/icon.png" }

type offlineRelease struct {
	name    string
	files   map[string]string
	screens []string
}

// release works the list out from the files as they are now: in development
// they change under the running server.
func ( handlers *Handlers ) release( icons *brand.Icons ) ( result *offlineRelease , err error ) {
	fsys := handlers.Static.FS()
	index , err := fs.ReadFile( fsys , "index.html" )
	if err != nil { return }
	worker , err := fs.ReadFile( fsys , "service_worker.js" )
	if err != nil { return }
	result = &offlineRelease{ files: map[string]string{} , screens: append( []string{ "/" } , handlers.Static.Screens()... ) }
	hash := func( body []byte ) ( text string ) {
		sum := sha256.Sum256( body )
		text = hex.EncodeToString( sum[ : ] )
		return
	}
	paths := append( []string{} , pageExtras... )
	for _ , match := range pageFile.FindAllSubmatch( index , -1 ) { paths = append( paths , string( match[ 1 ] ) ) }
	for _ , path := range paths {
		body , made := icons.File( path )
		if made == false {
			if body , err = fs.ReadFile( fsys , strings.TrimPrefix( path , "/" ) ); err != nil { return }
		}
		result.files[ path ] = hash( body )
	}
	if handlers.Language != nil { result.files[ "/api/language" ] = hash( handlers.Language.JSON() ) }

	names := []string{}
	for path := range result.files { names = append( names , path + " " + result.files[ path ] ) }
	slices.Sort( names )
	names = append( names , hash( index ) , hash( worker ) )
	result.name = hash( []byte( strings.Join( names , "\n" ) ) )[ : 16 ]
	return
}

func ( handlers *Handlers ) serviceWorker( icons *brand.Icons ) ( handler fiber.Handler ) {
	handler = func( c fiber.Ctx ) ( err error ) {
		body , read_err := fs.ReadFile( handlers.Static.FS() , "service_worker.js" )
		release , release_err := handlers.release( icons )
		if read_err != nil || release_err != nil {
			err = handlers.Static.NotFound( c )
			return
		}
		files , _ := json.Marshal( release.files )
		screens , _ := json.Marshal( release.screens )
		c.Set( fiber.HeaderCacheControl , "no-store, private" )
		c.Set( fiber.HeaderContentType , "text/javascript; charset=utf-8" )
		err = c.SendString( "const RELEASE = \"" + release.name + "\";\nconst FILES = " + string( files ) + ";\nconst SCREENS = " + string( screens ) + ";\n" + string( body ) )
		return
	}
	return
}
