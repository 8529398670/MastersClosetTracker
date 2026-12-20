package main

import (
	json "encoding/json"
	log "log"
	http "net/http"
	os "os"
	filepath "path/filepath"
	sync "sync"
	time "time"
)

// session is the closet's cookies, which this program keeps for every
// browser it lets in: the sign-in is this laptop's, not one browser's. It is
// session.json, readable only by this account, like a browser's own cookies.
type session struct {
	path string
	mu   sync.Mutex
	kept map[string]keptCookie
}

type keptCookie struct {
	Value   string    `json:"value"`
	Expires time.Time `json:"expires"`
}

func openSession( folder string ) ( jar *session ) {
	jar = &session{ path: filepath.Join( folder , "session.json" ) , kept: map[string]keptCookie{} }
	content , err := os.ReadFile( jar.path )
	if err == nil { err = json.Unmarshal( content , &jar.kept ) }
	if err != nil && os.IsNotExist( err ) == false { log.Printf( "session: %v" , err ) }
	return
}

// attach puts the cookies that are still good on a request to the server.
func ( jar *session ) attach( request *http.Request ) {
	jar.mu.Lock()
	defer jar.mu.Unlock()
	now := time.Now()
	for name , cookie := range jar.kept {
		if cookie.Expires.IsZero() || cookie.Expires.After( now ) { request.AddCookie( &http.Cookie{ Name: name , Value: cookie.Value } ) }
	}
}

// heard keeps what the server set, and forgets what it cleared.
func ( jar *session ) heard( response *http.Response ) {
	cookies := response.Cookies()
	if len( cookies ) == 0 { return }
	jar.mu.Lock()
	defer jar.mu.Unlock()
	now := time.Now()
	for _ , cookie := range cookies {
		expires := cookie.Expires
		if cookie.MaxAge > 0 { expires = now.Add( time.Duration( cookie.MaxAge ) * time.Second ) }
		if cookie.MaxAge < 0 || cookie.Value == "" || ( expires.IsZero() == false && expires.Before( now ) ) {
			delete( jar.kept , cookie.Name )
			continue
		}
		jar.kept[ cookie.Name ] = keptCookie{ Value: cookie.Value , Expires: expires }
	}
	jar.save()
}

func ( jar *session ) save() {
	content , err := json.Marshal( jar.kept )
	if err == nil { err = os.WriteFile( jar.path + ".new" , content , 0o600 ) }
	if err == nil { err = os.Rename( jar.path + ".new" , jar.path ) }
	if err != nil { log.Printf( "session: %v" , err ) }
}

// forget signs this laptop out here, as uninstall does.
func ( jar *session ) forget() {
	jar.mu.Lock()
	jar.kept = map[string]keptCookie{}
	jar.mu.Unlock()
	os.Remove( jar.path )
}
