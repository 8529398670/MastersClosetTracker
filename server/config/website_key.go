package config

import (
	ecdh "crypto/ecdh"
	rand "crypto/rand"
	base64 "encoding/base64"
	flag "flag"
	fmt "fmt"
	os "os"
	filepath "path/filepath"
)

// The website key is a P-256 pair, as static/js/closet/phone_code.js uses it.
// The public half goes in website.key: the website seals what families type
// with it. The private half opens those codes, so only the closet keeps it,
// sealed under the closet key. It is shown once and never written here.

// MakeWebsiteKey makes a new pair: the public half as an uncompressed point
// and the private half as a scalar, both unpadded base64url (as a JWK's d).
func MakeWebsiteKey() ( public string , private string , err error ) {
	key , err := ecdh.P256().GenerateKey( rand.Reader )
	if err != nil { return }
	public = base64.RawURLEncoding.EncodeToString( key.PublicKey().Bytes() )
	private = base64.RawURLEncoding.EncodeToString( key.Bytes() )
	return
}

// ValidWebsiteKey reports whether public is a whole public half: a point on
// the curve.
func ValidWebsiteKey( public string ) ( result bool ) {
	if websiteKeyPattern.MatchString( public ) == false { return }
	raw , err := base64.RawURLEncoding.DecodeString( public )
	if err != nil { return }
	_ , err = ecdh.P256().NewPublicKey( raw )
	result = err == nil
	return
}

// commandWebsiteKey makes the website key, writes its public half into
// website.key, and prints the private half once.
func commandWebsiteKey( arguments []string ) ( err error ) {
	set := flag.NewFlagSet( "config website-key" , flag.ExitOnError )
	explicit := set.String( "file" , "" , "config file to change (default: the one in use)" )
	replace := set.Bool( "replace" , false , "replace a website key that is already there" )
	set.Parse( arguments )
	path := *explicit
	if path == "" {
		path , _ = Locate()
	}
	raw , err := os.ReadFile( path )
	if err != nil { return }
	file , err := ReadFile( path )
	if err != nil { return }
	if file.Website.Key != "" && *replace == false {
		err = fmt.Errorf( "%s already has a website key. -replace makes a new one: codes already on families' phones and the info in printed tickets stop working, though their barcodes still do" , path )
		return
	}
	public , private , err := MakeWebsiteKey()
	if err != nil { return }
	edited , _ , err := EditChanges( raw , map[string]any{ "website.key": public } , path , false )
	if err != nil { return }
	in_place := InContainer() && path == pinned.ConfigFile
	backup := ""
	if in_place {
		backup = filepath.Join( pinned.AppDir , BackupFileName )
	}
	if err = writeConfigFile( path , edited , in_place , backup ); err != nil { return }
	fmt.Printf( "wrote the public half to website.key in %s\n\n" , path )
	fmt.Printf( "The private half, shown only now:\n\n  %s\n\n" , private )
	fmt.Println( "Paste it, as the owner, into Settings > Website Key on an unlocked closet laptop," )
	fmt.Println( "where it is kept sealed with the closet key. It is not saved anywhere else," )
	fmt.Println( "so do that before closing this window. Then run docker/run_site.sh so the" )
	fmt.Println( "website gets the public half." )
	return
}
