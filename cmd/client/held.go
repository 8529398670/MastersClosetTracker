package main

import (
	context "context"
	json "encoding/json"
	log "log"
	http "net/http"
	sync "sync"
	time "time"
)

// What the client holds for the browser while the closet is unlocked, and
// only in memory: the closet key, so a page opened or reloaded meanwhile needs
// no PIN, and the records the page already opened, so it does not decrypt them
// all again (static/js/closet/client.js). The sealed copy and the PIN-sealed
// key stay in the browser, as without the client.
//
// It all goes when the page locks the closet, after the closet's idle time
// with nobody using it, and once no page has been open for a while.
type held struct {
	mu    sync.Mutex
	token string
	// Opened bodies: the sealed body, and its text.
	texts map[string]string
	size  int
	used  time.Time
	seen  time.Time
}

const (
	// As Closet.idleMs.
	heldIdle = 30 * time.Minute
	// A page says it is there every 30 seconds.
	heldAlone  = 2 * time.Minute
	heldMax    = 64 << 20
	heldMaxOne = 8 << 20
)

// drop forgets everything. With the lock held.
func ( holding *held ) drop() {
	holding.token , holding.texts , holding.size = "" , nil , 0
}

// keepUp locks it once nobody uses it.
func ( holding *held ) keepUp( ctx context.Context ) {
	tick := time.NewTicker( 15 * time.Second )
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done(): return
		case now := <-tick.C: holding.expire( now )
		}
	}
}

// expire locks it when nobody has used it for the closet's idle time, or no
// page has been open for a while.
func ( holding *held ) expire( now time.Time ) {
	holding.mu.Lock()
	defer holding.mu.Unlock()
	if holding.token != "" && ( now.Sub( holding.used ) > heldIdle || now.Sub( holding.seen ) > heldAlone ) {
		holding.drop()
		log.Printf( "locked: nobody used it" )
	}
}

// routes answers /local/held/*, for a paired page of this client only.
func ( holding *held ) routes( w http.ResponseWriter , r *http.Request ) {
	holding.mu.Lock()
	defer holding.mu.Unlock()
	now := time.Now()
	switch r.Method + " " + r.URL.Path {
	case "GET /local/held":
		// The page asks when it opens, so it is there.
		if holding.token != "" { holding.seen = now }
		answer( w , http.StatusOK , map[string]any{ "token": holding.token } )
	case "POST /local/held":
		var asked struct{ Token string `json:"token"` }
		if json.NewDecoder( http.MaxBytesReader( w , r.Body , 64 << 10 ) ).Decode( &asked ) != nil || asked.Token == "" {
			refuse( w , http.StatusBadRequest , "client_refused" , "" )
			return
		}
		// Texts opened with another key are no use with this one.
		if asked.Token != holding.token { holding.drop() }
		holding.token , holding.used , holding.seen = asked.Token , now , now
		answer( w , http.StatusOK , map[string]any{} )
	case "POST /local/held/lock":
		holding.drop()
		answer( w , http.StatusOK , map[string]any{} )
	case "POST /local/held/used" , "POST /local/held/seen":
		if holding.token == "" {
			answer( w , http.StatusOK , map[string]any{ "held": false } )
			return
		}
		holding.seen = now
		if r.URL.Path == "/local/held/used" { holding.used = now }
		answer( w , http.StatusOK , map[string]any{ "held": true } )
	case "GET /local/held/texts":
		pairs := make( [][2]string , 0 , len( holding.texts ) )
		for body , text := range holding.texts { pairs = append( pairs , [2]string{ body , text } ) }
		answer( w , http.StatusOK , map[string]any{ "texts": pairs } )
	case "POST /local/held/texts":
		var asked struct{ Texts [][2]string `json:"texts"` }
		if holding.token == "" || json.NewDecoder( http.MaxBytesReader( w , r.Body , heldMaxOne ) ).Decode( &asked ) != nil {
			refuse( w , http.StatusBadRequest , "client_refused" , "" )
			return
		}
		if holding.texts == nil { holding.texts = map[string]string{} }
		for _ , pair := range asked.Texts {
			if _ , there := holding.texts[ pair[ 0 ] ]; there { continue }
			if holding.size + len( pair[ 0 ] ) + len( pair[ 1 ] ) > heldMax { break }
			holding.texts[ pair[ 0 ] ] = pair[ 1 ]
			holding.size += len( pair[ 0 ] ) + len( pair[ 1 ] )
		}
		answer( w , http.StatusOK , map[string]any{} )
	default:
		refuse( w , http.StatusNotFound , "client_refused" , "" )
	}
}
