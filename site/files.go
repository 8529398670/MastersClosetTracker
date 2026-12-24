package main

import (
	bytes "bytes"
	sha256 "crypto/sha256"
	hex "encoding/hex"
	json "encoding/json"
	fmt "fmt"
	html "html"
	http "net/http"
	url "net/url"
	os "os"
	path "path"
	filepath "path/filepath"
	regexp "regexp"
	slices "slices"
	strings "strings"
	time "time"

	yaml "gopkg.in/yaml.v3"
)

// shared is every file of the closet app that the website also uses: path ->
// content type. Nothing else of static/ is served or even in the image
// (docker/site/Dockerfile copies the same list).
var shared = map[string]string{
	"/vendor/bootstrap.min.css":           "text/css; charset=utf-8",
	"/vendor/bootstrap-icons.min.css":     "text/css; charset=utf-8",
	"/vendor/fonts/bootstrap-icons.woff2": "font/woff2",
	"/vendor/qrcode.js":                   "text/javascript; charset=utf-8",
	"/css/style.css":                      "text/css; charset=utf-8",
	"/img/logo.png":                       "image/png",
	"/img/verified.png":                   "image/png",
	"/icon.png":                           "image/png",
	"/js/dom.js":                          "text/javascript; charset=utf-8",
	"/js/i18n.js":                         "text/javascript; charset=utf-8",
	"/js/closet/pieces.js":                "text/javascript; charset=utf-8",
	"/js/closet/languages.js":             "text/javascript; charset=utf-8",
	"/js/closet/phone_code.js":            "text/javascript; charset=utf-8",
	"/js/closet/look.js":                  "text/javascript; charset=utf-8",
	"/js/closet/pass.js":                  "text/javascript; charset=utf-8",
	"/js/closet/print_page.js":            "text/javascript; charset=utf-8",
	"/js/closet/family_form.js":           "text/javascript; charset=utf-8",
}

// own is the website's own files, in site/www.
var own = map[string]string{
	"/site/site.css":        "text/css; charset=utf-8",
	"/site/phone.js":        "text/javascript; charset=utf-8",
	"/site/home.js":         "text/javascript; charset=utf-8",
	"/site/join.js":         "text/javascript; charset=utf-8",
	"/site/edit_form.js":    "text/javascript; charset=utf-8",
	"/site/touch-icon.png":  "image/png",
	"/manifest.webmanifest": "application/manifest+json",
}

// words is what the website shows out of config/language.yaml: all of site,
// and these of the closet app's, which are the form's. A name ending in _ is
// every key that starts with it.
var words = []string{
	"field_" , "choice_ticket_name_" , "ticket_name_closets" , "setting_ticket_name" , "add_member" , "remove_member",
	"add_field" , "change_this" , "on_file" , "not_on_phone" , "address",
	"member_age" , "member_sex" , "age" , "sex" , "male" , "female" , "boy" , "girl" , "man" , "woman" , "spouse",
	"size_hint" , "size_full" , "name_needed" , "pass_label" , "logo",
}

// asked is a script or stylesheet as a page asks for it.
var asked = regexp.MustCompile( `(src|href)="(/[^"?]+\.(?:js|css))"` )

const htmlType = "text/html; charset=utf-8"

type file struct {
	kind    string
	content []byte
	tag     string
}

func newFile( kind string , content []byte ) ( made file ) {
	sum := sha256.Sum256( content )
	made = file{ kind: kind , content: content , tag: `"` + hex.EncodeToString( sum[ :12 ] ) + `"` }
	return
}

type site struct {
	settings Settings
	files    map[string]file
	headers  map[string]string
	links    *links
}

func newSite( settings Settings , root string ) ( made *site , err error ) {
	made = &site{ settings: settings , files: map[string]file{} , links: newLinks( settings.Closet ) }
	read := func( at string , kind string , name string ) {
		var content []byte
		if err != nil { return }
		if content , err = os.ReadFile( filepath.Join( root , name ) ); err == nil { made.files[ at ] = newFile( kind , content ) }
	}
	for at , kind := range shared { read( at , kind , "static" + at ) }
	for at , kind := range own { read( at , kind , "site/www/" + path.Base( at ) ) }
	read( "/" , htmlType , "site/www/index.html" )
	read( "/join" , htmlType , "site/www/join.html" )
	read( "/sw.js" , "text/javascript; charset=utf-8" , "site/www/sw.js" )
	read( "/api/language" , "application/json" , "config/language.yaml" )
	if err != nil { return }
	language , err := phoneWords( made.files[ "/api/language" ].content )
	if err != nil { return }
	made.files[ "/api/language" ] = newFile( "application/json" , language )

	fill := strings.NewReplacer( "{{key}}" , html.EscapeString( settings.Key ) , "{{calendar}}" , html.EscapeString( settings.Calendar ) )
	// Pages ask for each script and stylesheet by its content: /site/phone.js?v=...
	// A proxy like Cloudflare can tell phones to keep those for hours, whatever
	// Cache-Control says here, and an old script cannot read a new ticket.
	versioned := map[string]string{}
	for _ , at := range []string{ "/" , "/join" } {
		page := asked.ReplaceAllStringFunc( fill.Replace( string( made.files[ at ].content ) ) , func( found string ) string {
			parts := asked.FindStringSubmatch( found )
			wanted , ok := made.files[ parts[ 2 ] ]
			if ok == false { return found }
			versioned[ parts[ 2 ] ] = parts[ 2 ] + "?v=" + strings.Trim( wanted.tag , `"` )
			return parts[ 1 ] + `="` + versioned[ parts[ 2 ] ] + `"`
		} )
		made.files[ at ] = newFile( htmlType , []byte( page ) )
	}

	// The service worker names its copy after everything in it, so a change to
	// any file is a new copy.
	list , whole := []string{} , sha256.New()
	for at := range made.files {
		if at != "/sw.js" { list = append( list , at ) }
	}
	slices.Sort( list )
	for _ , at := range list { fmt.Fprintln( whole , at , made.files[ at ].tag ) }
	for index , at := range list {
		if address , ok := versioned[ at ]; ok { list[ index ] = address }
	}
	encoded , err := json.Marshal( list )
	if err != nil { return }
	worker := strings.NewReplacer( "{{release}}" , hex.EncodeToString( whole.Sum( nil )[ :8 ] ) , `"{{files}}"` , string( encoded ) )
	made.files[ "/sw.js" ] = newFile( made.files[ "/sw.js" ].kind , []byte( worker.Replace( string( made.files[ "/sw.js" ].content ) ) ) )

	frames := "'none'"
	if calendar , _ := url.Parse( settings.Calendar ); calendar != nil && calendar.Host != "" { frames = "https://" + calendar.Host }
	made.headers = map[string]string{
		// QR codes are drawn from data: and saved as blob: pictures.
		"Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; " +
			"connect-src 'self'; worker-src 'self'; manifest-src 'self'; frame-src " + frames + "; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
		"X-Frame-Options":                   "DENY",
		"X-Content-Type-Options":            "nosniff",
		"Referrer-Policy":                   "no-referrer",
		"Permissions-Policy":                "geolocation=(), microphone=(), camera=(), payment=(), usb=()",
		"Cross-Origin-Opener-Policy":        "same-origin",
		"Cross-Origin-Resource-Policy":      "same-origin",
		"X-Permitted-Cross-Domain-Policies": "none",
		"Strict-Transport-Security":         "max-age=63072000",
		// Kept copies are checked each time, so a fix reaches phones at once. A
		// proxy may change this for scripts and styles, which have versions.
		"Cache-Control": "no-cache",
	}
	return
}

// phoneWords is the part of language.yaml the website shows, as JSON.
func phoneWords( raw []byte ) ( encoded []byte , err error ) {
	var all struct {
		Site   map[string]string `yaml:"site"`
		Closet map[string]string `yaml:"closet"`
	}
	if err = yaml.Unmarshal( raw , &all ); err != nil { return }
	closet := map[string]string{}
	for name , text := range all.Closet {
		for _ , wanted := range words {
			if name == wanted || strings.HasSuffix( wanted , "_" ) && strings.HasPrefix( name , wanted ) { closet[ name ] = text }
		}
	}
	encoded , err = json.Marshal( map[string]any{ "site": all.Site , "closet": closet } )
	return
}

func ( made *site ) ServeHTTP( w http.ResponseWriter , r *http.Request ) {
	for name , value := range made.headers { w.Header().Set( name , value ) }
	if r.URL.Path == "/keep" {
		keep( w , r )
		return
	}
	if strings.HasPrefix( r.URL.Path , "/link/" ) {
		made.links.ServeHTTP( w , r )
		return
	}
	if r.URL.Path == "/look" {
		made.links.look( w , r )
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set( "Allow" , "GET, HEAD" )
		http.Error( w , "Method not allowed" , http.StatusMethodNotAllowed )
		return
	}
	switch r.URL.Path {
	case "/api/health":
		w.Header().Set( "Content-Type" , "application/json" )
		w.Write( []byte( `{"ok":true}` ) )
		return
	case "/ical":
		if made.settings.ICal != "" {
			http.Redirect( w , r , made.settings.ICal , http.StatusFound )
			return
		}
	case "/favicon.ico":
		r.URL.Path = "/icon.png"
	}
	found , ok := made.files[ r.URL.Path ]
	if ok == false {
		http.Error( w , "Not found" , http.StatusNotFound )
		return
	}
	w.Header().Set( "Content-Type" , found.kind )
	w.Header().Set( "ETag" , found.tag )
	http.ServeContent( w , r , "" , time.Time{} , bytes.NewReader( found.content ) )
}
