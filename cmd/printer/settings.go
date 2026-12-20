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
	// Closets are the origins that may print.
	Closets []string `json:"closets"`
	// Secret lets a newer copy stop this one. No web page knows it.
	Secret string `json:"secret"`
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

func writeSettings( folder string , closets []string ) ( err error ) {
	content , err := json.MarshalIndent( settings{ Closets: closets , Secret: rand.Text() } , "" , "  " )
	if err != nil { return }
	err = os.WriteFile( settingsPath( folder ) , append( content , '\n' ) , 0o600 )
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
