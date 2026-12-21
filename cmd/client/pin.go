package main

import (
	bytes "bytes"
	json "encoding/json"
	fmt "fmt"
	io "io"
	log "log"
	http "net/http"
	os "os"
	strings "strings"
	time "time"
)

// Signing the laptop in. The copy the Account screen's command fetched carries
// a token (server/clientstamp), kept in settings.json as Enroll. The token
// alone signs nothing in: until the PIN the Account screen showed is typed
// here, in the browser, every page of the closet is this one. The server
// counts wrong PINs; the fifth spends the token.

// pinPage takes the PIN. Its box has a fixed size, and the line under the
// input keeps its height when empty, so nothing moves while it loads or
// answers.
const pinPage = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Masters Closet</title><script src="/pin.js" defer></script>
<style>
html,body{height:100%;margin:0}
body{font-family:system-ui,sans-serif;color:#333;display:flex;align-items:center;justify-content:center;padding:1rem;box-sizing:border-box}
main{width:22rem;max-width:100%;text-align:center}
h1{color:#913C67;font-size:1.4rem;margin:0 0 .75rem}
p{margin:0 0 1rem}
form{display:flex;gap:.5rem;align-items:center;justify-content:center}
input{font:inherit;font-size:1.6rem;letter-spacing:.4em;text-align:center;width:7.5rem;padding:.4rem .2rem .4rem .6rem;border:1px solid #aaa;border-radius:.4rem;box-sizing:border-box}
button{font:inherit;padding:.6rem 1rem;border:0;border-radius:.4rem;background:#913C67;color:#fff;cursor:pointer}
button:disabled{opacity:.6;cursor:default}
#say{min-height:3em;margin:.75rem 0 0}
</style>
</head><body><main><h1>Masters Closet</h1>
<p>Type the 4-digit PIN the Account screen showed when this laptop was set up.</p>
<form id="pin-form" autocomplete="off">
<input id="pin" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" required autofocus aria-label="PIN">
<button id="go" type="submit">Sign in</button>
</form>
<p id="say" role="status"></p>
</main></body></html>
`

const pinScript = `( () => {
  // The closet key set-up brought (pair.go), kept until signed in.
  const key = location.hash.startsWith( "#k=" ) ? location.hash.slice( 3 ) : "";
  if ( key ) history.replaceState( null , "" , location.pathname + location.search );
  const form = document.getElementById( "pin-form" );
  const input = document.getElementById( "pin" );
  const go = document.getElementById( "go" );
  const say = ( text ) => { document.getElementById( "say" ).textContent = text; };
  let busy = false;
  const send = async () => {
    const pin = input.value.trim();
    if ( busy || !/^[0-9]{4}$/.test( pin ) ) return;
    busy = true;
    go.disabled = true;
    say( "Checking..." );
    try {
      const answer = await fetch( "/local/pin" , { method: "POST" , headers: { "Content-Type": "application/json" } , body: JSON.stringify( { pin: pin } ) } );
      const reply = await answer.json().catch( () => ( {} ) );
      // The page is at "/" already, so going to "/#k=..." would only change
      // the address: load it again instead.
      if ( answer.ok ) {
        history.replaceState( null , "" , "/" + ( key ? "#k=" + key : "" ) );
        return location.reload();
      }
      say( reply.error || "That did not work." );
      if ( reply.gone ) { input.disabled = true; return; }
      input.value = "";
      input.focus();
    } catch ( error ) {
      say( "This laptop's Masters Closet program is not answering. Open Masters Closet from its icon." );
    } finally {
      busy = false;
      go.disabled = input.disabled;
    }
  };
  input.addEventListener( "input" , () => {
    input.value = input.value.replace( /[^0-9]/g , "" ).slice( 0 , 4 );
    if ( input.value.length === 4 ) send();
  } );
  form.addEventListener( "submit" , ( event ) => { event.preventDefault(); send(); } );
} )();
`

// pending is the token waiting for its PIN, or "".
func ( helper *helper ) pending() ( token string ) {
	helper.mu.Lock()
	token = helper.settings.Enroll
	helper.mu.Unlock()
	return
}

// forgetToken drops the token once it signed in or can no longer.
func ( helper *helper ) forgetToken() {
	helper.mu.Lock()
	helper.settings.Enroll = ""
	err := saveSettings( helper.folder , helper.settings )
	helper.mu.Unlock()
	if err != nil { log.Printf( "settings: %v" , err ) }
}

// pinRoutes is every page while the token waits for its PIN. The browser was
// let in already (pair.go).
func ( helper *helper ) pinRoutes( w http.ResponseWriter , r *http.Request ) {
	switch {
	case r.Method == http.MethodGet && r.URL.Path == "/pin.js":
		w.Header().Set( "Content-Type" , "text/javascript; charset=utf-8" )
		w.Header().Set( "Cache-Control" , "no-store" )
		_ , _ = w.Write( []byte( pinScript ) )
	case r.Method == http.MethodPost && r.URL.Path == "/local/pin":
		var asked struct{ PIN string `json:"pin"` }
		if json.NewDecoder( http.MaxBytesReader( w , r.Body , 1024 ) ).Decode( &asked ) != nil {
			refuse( w , http.StatusBadRequest , "client_failed" , "" )
			return
		}
		helper.enroll( w , strings.TrimSpace( asked.PIN ) )
	case r.Method == http.MethodGet && strings.HasPrefix( r.URL.Path , "/api/" ) == false && strings.HasPrefix( r.URL.Path , "/local/" ) == false:
		w.Header().Set( "Cache-Control" , "no-store" )
		page( w , http.StatusOK , pinPage )
	default:
		refuse( w , http.StatusForbidden , "client_not_signed_in" , "" )
	}
}

// enroll posts the token and the PIN to the closet, and keeps the sign-in it
// answers with.
func ( helper *helper ) enroll( w http.ResponseWriter , pin string ) {
	token := helper.pending()
	if token == "" {
		answer( w , http.StatusOK , map[string]any{ "ok": true } )
		return
	}
	name , _ := os.Hostname()
	body , _ := json.Marshal( map[string]string{ "token": token , "pin": pin , "name": name } )
	request , err := http.NewRequest( http.MethodPost , helper.closet + "/api/client/enroll" , bytes.NewReader( body ) )
	if err != nil {
		answer( w , http.StatusInternalServerError , map[string]any{ "error": err.Error() } )
		return
	}
	request.Header.Set( "Content-Type" , "application/json" )
	response , err := ( &http.Client{ Timeout: 30 * time.Second } ).Do( request )
	if err != nil {
		log.Printf( "sign-in: %v" , err )
		answer( w , http.StatusBadGateway , map[string]any{ "error": "The closet could not be reached. Check the internet, then type the PIN again." } )
		return
	}
	defer response.Body.Close()
	var reply struct {
		Error     string `json:"error"`
		TriesLeft *int   `json:"tries_left"`
	}
	_ = json.NewDecoder( io.LimitReader( response.Body , 64 << 10 ) ).Decode( &reply )
	switch {
	case response.StatusCode == http.StatusOK:
		helper.jar.heard( response )
		helper.forgetToken()
		log.Print( "signed in with the PIN" )
		answer( w , http.StatusOK , map[string]any{ "ok": true } )
	case response.StatusCode == http.StatusForbidden && reply.TriesLeft != nil:
		answer( w , http.StatusForbidden , map[string]any{ "error": fmt.Sprintf( "That is not the PIN. %d %s left." , *reply.TriesLeft , map[bool]string{ true: "try" , false: "tries" }[ *reply.TriesLeft == 1 ] ) } )
	case response.StatusCode == http.StatusForbidden:
		helper.forgetToken()
		log.Print( "sign-in: the token is spent" )
		answer( w , http.StatusForbidden , map[string]any{ "gone": true , "error": "This set-up can no longer sign in: it expired, was used, or had too many wrong PINs. On the closet's Account screen, under Laptop client, make a new command and run it here." } )
	default:
		log.Printf( "sign-in: %s %s" , response.Status , reply.Error )
		answer( w , http.StatusBadGateway , map[string]any{ "error": "The closet did not answer as it should. Type the PIN again in a moment." } )
	}
}
