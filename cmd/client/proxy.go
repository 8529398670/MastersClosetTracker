package main

import (
	json "encoding/json"
	log "log"
	http "net/http"
	httputil "net/http/httputil"
	url "net/url"
	strings "strings"
	sync "sync"
)

// The page's calls to the server go through here: this program adds the
// laptop's sign-in, and the browser never holds it.

// dropped are headers of the browser's that do not go on to the server.
var dropped = []string{ "Cookie" , "Origin" , "Referer" , "Sec-Fetch-Site" , "Sec-Fetch-Mode" , "Sec-Fetch-Dest" , "Sec-Fetch-User" }

// unsent are headers of the server's that do not come back to the browser.
var unsent = []string{ "Set-Cookie" , "Strict-Transport-Security" , "Alt-Svc" }

type relay struct {
	closet  *url.URL
	jar     *session
	proxy   *httputil.ReverseProxy
	// version is the server's build, as its last answer named it: a new one
	// means a new release of the pages to keep.
	mu      sync.Mutex
	version string
	nudge   chan struct{}
}

func newRelay( origin string , jar *session , transport http.RoundTripper , nudge chan struct{} ) ( kept *relay , err error ) {
	closet , err := url.Parse( origin )
	if err != nil { return }
	kept = &relay{ closet: closet , jar: jar , nudge: nudge }
	kept.proxy = &httputil.ReverseProxy{
		Rewrite: func( out *httputil.ProxyRequest ) {
			out.SetURL( closet )
			out.Out.Host = closet.Host
			for _ , name := range dropped { out.Out.Header.Del( name ) }
			jar.attach( out.Out )
		},
		ModifyResponse: func( response *http.Response ) ( err error ) {
			jar.heard( response )
			for _ , name := range unsent { response.Header.Del( name ) }
			// A redirect to the server's own address comes back to this one.
			if where := response.Header.Get( "Location" ); strings.HasPrefix( where , origin + "/" ) {
				response.Header.Set( "Location" , strings.TrimPrefix( where , origin ) )
			}
			kept.heard( response.Header.Get( "X-App-Version" ) )
			return
		},
		ErrorHandler: func( w http.ResponseWriter , r *http.Request , err error ) {
			if r.Context().Err() == nil { log.Printf( "server: %v" , err ) }
			// As the page takes a server it cannot reach.
			w.Header().Set( "Content-Type" , "application/json" )
			w.WriteHeader( http.StatusBadGateway )
			_ = json.NewEncoder( w ).Encode( map[string]any{ "code": "offline" , "error": "the closet's server cannot be reached" } )
		},
		// The live updates are a stream: each event goes on at once.
		FlushInterval: -1,
		Transport:     transport,
	}
	return
}

func ( kept *relay ) heard( version string ) {
	if version == "" { return }
	kept.mu.Lock()
	changed := kept.version != "" && kept.version != version
	kept.version = version
	kept.mu.Unlock()
	if changed {
		select {
		case kept.nudge <- struct{}{}:
		default:
		}
	}
}

func ( kept *relay ) ServeHTTP( w http.ResponseWriter , r *http.Request ) {
	kept.proxy.ServeHTTP( w , r )
}
