package main

import (
	rand "crypto/rand"
	subtle "crypto/subtle"
	json "encoding/json"
	http "net/http"
	sync "sync"
	time "time"
)

// Letting a browser in. Every call to this program needs its cookie, which
// only a browser that was let in has: another program on this computer, or a
// web page, cannot use the laptop's sign-in or read the closet through it.
//
// "closet open" (the icon) asks the running copy for a code, with the secret
// in settings.json, and opens /pair#<code> in the browser. The code is in the
// part of the address a browser never sends; the page posts it back once, and
// gets the cookie. A code works once, for two minutes. After the code may come
// "&k=" and the closet key, which the page carries on to the closet's own.

const (
	pairCookie = "closet_client"
	pairFor    = 2 * time.Minute
)

type pairing struct {
	mu    sync.Mutex
	codes map[string]time.Time
}

func ( pairs *pairing ) make() ( code string ) {
	code = rand.Text()
	pairs.mu.Lock()
	defer pairs.mu.Unlock()
	if pairs.codes == nil { pairs.codes = map[string]time.Time{} }
	now := time.Now()
	for old , until := range pairs.codes {
		if until.Before( now ) { delete( pairs.codes , old ) }
	}
	pairs.codes[ code ] = now.Add( pairFor )
	return
}

// use spends a code: true if it was a good one.
func ( pairs *pairing ) use( code string ) ( ok bool ) {
	pairs.mu.Lock()
	defer pairs.mu.Unlock()
	for each , until := range pairs.codes {
		if subtle.ConstantTimeCompare( []byte( each ) , []byte( code ) ) == 1 {
			delete( pairs.codes , each )
			ok = until.After( time.Now() )
		}
	}
	return
}

// The page that takes the code. Its script is a file of its own, for the
// security policy: no script is written into a page.
const pairPage = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Masters Closet</title><script src="/pair.js" defer></script>
<style>body{font-family:system-ui,sans-serif;margin:3rem auto;max-width:32rem;padding:0 1rem;color:#333}h1{color:#913C67;font-size:1.4rem}</style>
</head><body><h1>Masters Closet</h1><p id="say">Connecting this browser...</p></body></html>
`

const pairScript = `( async () => {
  const [ code , key ] = decodeURIComponent( location.hash.slice( 1 ) ).split( "&k=" );
  history.replaceState( null , "" , "/pair" );
  const say = ( text ) => { document.getElementById( "say" ).textContent = text; };
  if ( !code ) return say( "Open Masters Closet from its icon to connect this browser." );
  try {
    const answer = await fetch( "/pair" , { method: "POST" , headers: { "Content-Type": "application/json" } , body: JSON.stringify( { code: code } ) } );
    if ( answer.ok ) return location.replace( "/" + ( key ? "#k=" + key : "" ) );
  } catch ( error ) { /* said below */ }
  say( "That did not work: the link is used up or too old. Open Masters Closet from its icon again." );
} )();
`

// The page a browser that was not let in gets, in place of the closet.
const strangerPage = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Masters Closet</title>
<style>body{font-family:system-ui,sans-serif;margin:3rem auto;max-width:32rem;padding:0 1rem;color:#333}h1{color:#913C67;font-size:1.4rem}</style>
</head><body><h1>Masters Closet</h1><p>This browser is not connected yet. Open Masters Closet from its icon, and it opens here connected.</p></body></html>
`

func ( helper *helper ) pairRoutes( w http.ResponseWriter , r *http.Request ) ( done bool ) {
	done = true
	switch r.Method + " " + r.URL.Path {
	case "GET /pair":
		page( w , http.StatusOK , pairPage )
	case "GET /pair.js":
		w.Header().Set( "Content-Type" , "text/javascript; charset=utf-8" )
		w.Header().Set( "Cache-Control" , "no-store" )
		_ , _ = w.Write( []byte( pairScript ) )
	case "POST /pair":
		var asked struct{ Code string `json:"code"` }
		if r.Header.Get( "Origin" ) != self || json.NewDecoder( http.MaxBytesReader( w , r.Body , 1024 ) ).Decode( &asked ) != nil || helper.pairs.use( asked.Code ) == false {
			refuse( w , http.StatusForbidden , "client_not_paired" , "" )
			return
		}
		cookie := rand.Text() + rand.Text()
		helper.mu.Lock()
		helper.settings.admit( cookie )
		err := saveSettings( helper.folder , helper.settings )
		helper.mu.Unlock()
		if err != nil {
			refuse( w , http.StatusInternalServerError , "client_failed" , err.Error() )
			return
		}
		http.SetCookie( w , &http.Cookie{ Name: pairCookie , Value: cookie , Path: "/" , MaxAge: 10 * 365 * 24 * 3600 , HttpOnly: true , SameSite: http.SameSiteStrictMode } )
		w.WriteHeader( http.StatusNoContent )
	default:
		done = false
	}
	return
}

// admitted says whether the request is from a browser that was let in.
func ( helper *helper ) admitted( r *http.Request ) ( ok bool ) {
	cookie , err := r.Cookie( pairCookie )
	if err != nil { return }
	helper.mu.Lock()
	ok = helper.settings.admitted( cookie.Value )
	helper.mu.Unlock()
	return
}

func page( w http.ResponseWriter , status int , html string ) {
	header := w.Header()
	header.Set( "Content-Type" , "text/html; charset=utf-8" )
	header.Set( "Content-Security-Policy" , "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" )
	header.Set( "Referrer-Policy" , "no-referrer" )
	w.WriteHeader( status )
	_ , _ = w.Write( []byte( html ) )
}
