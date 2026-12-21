package main

import (
	json "encoding/json"
	http "net/http"
	url "net/url"
	regexp "regexp"
)

// Safari erases what a page's script saved after seven days of use without a
// visit, but not a cookie a server set. So a phone sends its barcode, its
// encrypted code and the encrypted details of its ticket here and gets them back as cookies that last 400 days, the
// longest a browser allows. Nothing is stored or logged, and its readable
// details are never sent.
const keepSeconds = 400 * 24 * 60 * 60

// keepCodeMost is below the 4096 bytes a browser allows a cookie.
const keepCodeMost = 3500

var (
	keptPass = regexp.MustCompile( `^[A-Za-z0-9-]{1,32}$` )
	keptCode = regexp.MustCompile( `^MC2-[A-Z2-7]+$` )
	keptTicket = regexp.MustCompile( `^[A-Z2-7]+$` )
)

// ownPage is whether one of this website's own pages sent this.
func ownPage( r *http.Request ) ( ok bool ) {
	origin , err := url.Parse( r.Header.Get( "Origin" ) )
	ok = err == nil && origin.Host != "" && origin.Host == r.Host && r.Header.Get( "Content-Type" ) == "application/json"
	return
}

func keep( w http.ResponseWriter , r *http.Request ) {
	if r.Method != http.MethodPost {
		w.Header().Set( "Allow" , "POST" )
		http.Error( w , "Method not allowed" , http.StatusMethodNotAllowed )
		return
	}
	if ownPage( r ) == false {
		http.Error( w , "Forbidden" , http.StatusForbidden )
		return
	}
	var sent struct {
		Pass string `json:"pass"`
		Code string `json:"code"`
		Ticket string `json:"ticket"`
	}
	if json.NewDecoder( http.MaxBytesReader( w , r.Body , 8 << 10 ) ).Decode( &sent ) != nil ||
		sent.Pass != "" && keptPass.MatchString( sent.Pass ) == false || sent.Code != "" && ( len( sent.Code ) > keepCodeMost || keptCode.MatchString( sent.Code ) == false ) ||
		sent.Ticket != "" && ( len( sent.Ticket ) > keepCodeMost || keptTicket.MatchString( sent.Ticket ) == false ) {
		http.Error( w , "Bad request" , http.StatusBadRequest )
		return
	}
	for name , value := range map[string]string{ "mct-pass": sent.Pass , "mct-code": sent.Code , "mct-ticket": sent.Ticket } {
		age := keepSeconds
		if value == "" { age = -1 }
		// The page's script reads it back, so it cannot be HttpOnly.
		http.SetCookie( w , &http.Cookie{ Name: name , Value: value , Path: "/" , MaxAge: age , Secure: true , SameSite: http.SameSiteStrictMode } )
	}
	w.WriteHeader( http.StatusNoContent )
}
