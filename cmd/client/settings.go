package main

import (
	rand "crypto/rand"
	sha256 "crypto/sha256"
	hex "encoding/hex"
	json "encoding/json"
	fmt "fmt"
	url "net/url"
	os "os"
	filepath "path/filepath"
	slices "slices"
	strings "strings"
)

// settings is settings.json, which install writes.
type settings struct {
	// Closet is the closet's server, as an origin.
	Closet string `json:"closet"`
	// Secret lets a newer copy stop this one, and the open command ask it to
	// let a browser in. No web page knows it.
	Secret string `json:"secret"`
	// Browsers are the hashes of the cookies of the browsers let in.
	Browsers []string `json:"browsers,omitempty"`
	// Enroll is the token its copy carried, until the PIN signs it in
	// (pin.go). It signs nothing in alone.
	Enroll string `json:"enroll,omitempty"`
}

// maxBrowsers is how many let-in browsers are remembered: the oldest goes.
const maxBrowsers = 20

func settingsPath( folder string ) ( path string ) {
	path = filepath.Join( folder , "settings.json" )
	return
}

func readSettings( folder string ) ( found settings , err error ) {
	content , err := os.ReadFile( settingsPath( folder ) )
	if err != nil { return }
	err = json.Unmarshal( content , &found )
	return
}

func saveSettings( folder string , kept settings ) ( err error ) {
	content , err := json.MarshalIndent( kept , "" , "  " )
	if err != nil { return }
	path := settingsPath( folder )
	if err = os.WriteFile( path + ".new" , append( content , '\n' ) , 0o600 ); err != nil { return }
	err = os.Rename( path + ".new" , path )
	return
}

// newSettings is a fresh settings.json for closet, keeping the browsers
// already let in when it is the same closet.
func newSettings( folder string , closet string ) ( made settings ) {
	made = settings{ Closet: closet , Secret: rand.Text() }
	if old , err := readSettings( folder ); err == nil && old.Closet == closet { made.Browsers = old.Browsers }
	return
}

// hashOf is how a browser's cookie is kept: whoever reads settings.json
// cannot be that browser.
func hashOf( text string ) ( hash string ) {
	sum := sha256.Sum256( []byte( text ) )
	hash = hex.EncodeToString( sum[ : ] )
	return
}

func ( kept *settings ) admit( cookie string ) {
	kept.Browsers = append( kept.Browsers , hashOf( cookie ) )
	if len( kept.Browsers ) > maxBrowsers { kept.Browsers = kept.Browsers[ len( kept.Browsers ) - maxBrowsers : ] }
}

func ( kept *settings ) admitted( cookie string ) ( ok bool ) {
	ok = cookie != "" && slices.Contains( kept.Browsers , hashOf( cookie ) )
	return
}

// closetOrigin is an address as a browser sends it in Origin: no path, and no
// port that goes without saying. Only this computer may be without https.
func closetOrigin( address string ) ( origin string , err error ) {
	parsed , err := url.Parse( strings.TrimSpace( address ) )
	if err != nil { return }
	host := strings.ToLower( parsed.Hostname() )
	local := parsed.Scheme == "http" && slices.Contains( []string{ "localhost" , "127.0.0.1" } , host )
	if host == "" || ( parsed.Scheme != "https" && local == false ) || parsed.User != nil {
		err = fmt.Errorf( "%q is not an address like https://closet.example.org" , address )
		return
	}
	origin = parsed.Scheme + "://" + host
	if port := parsed.Port(); port != "" && port != map[string]string{ "https": "443" , "http": "80" }[ parsed.Scheme ] { origin += ":" + port }
	return
}
