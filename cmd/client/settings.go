package main

import (
	rand "crypto/rand"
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
	// Secret lets a newer copy stop this one. No web page knows it.
	Secret string `json:"secret"`
	// Token is this helper's token from the closet (POST
	// /api/client/register), which fetches its updates and nothing else.
	Token string `json:"token,omitempty"`
}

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

// newSettings is a fresh settings.json for closet.
func newSettings( closet string ) ( made settings ) {
	made = settings{ Closet: closet , Secret: rand.Text() }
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
