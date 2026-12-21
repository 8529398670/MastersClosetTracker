package config

import (
	ecdh "crypto/ecdh"
	base64 "encoding/base64"
	filepath "path/filepath"
	testing "testing"
)

func TestMakeWebsiteKeyIsOnePair( t *testing.T ) {
	public , private , err := MakeWebsiteKey()
	if err != nil { t.Fatal( err ) }
	if ValidWebsiteKey( public ) == false { t.Fatalf( "public half %q is not valid" , public ) }
	if len( private ) != 43 { t.Fatalf( "private half is %d letters, want 43" , len( private ) ) }
	raw , err := base64.RawURLEncoding.DecodeString( private )
	if err != nil { t.Fatal( err ) }
	key , err := ecdh.P256().NewPrivateKey( raw )
	if err != nil { t.Fatal( err ) }
	if base64.RawURLEncoding.EncodeToString( key.PublicKey().Bytes() ) != public { t.Fatal( "the halves are not one pair" ) }
	off := []byte( public )
	off[ 40 ] = map[bool]byte{ true: 'A' , false: 'B' }[ off[ 40 ] != 'A' ]
	if ValidWebsiteKey( string( off ) ) { t.Fatal( "a point off the curve passed" ) }
}

func TestWebsiteKeyCommandWritesThePublicHalfOnce( t *testing.T ) {
	useTestDefaults( t )
	path := filepath.Join( t.TempDir() , "config.yaml" )
	if _ , err := WriteNew( path ); err != nil { t.Fatal( err ) }
	if err := commandWebsiteKey( []string{ "-file" , path } ); err != nil { t.Fatal( err ) }
	file , err := ReadFile( path )
	if err != nil { t.Fatal( err ) }
	first := file.Website.Key
	if ValidWebsiteKey( first ) == false { t.Fatalf( "website.key is %q" , first ) }
	if err = commandWebsiteKey( []string{ "-file" , path } ); err == nil { t.Fatal( "a second key replaced the first without -replace" ) }
	if err = commandWebsiteKey( []string{ "-file" , path , "-replace" } ); err != nil { t.Fatal( err ) }
	if file , _ = ReadFile( path ); file.Website.Key == first || ValidWebsiteKey( file.Website.Key ) == false { t.Fatal( "-replace did not write a new key" ) }
}

func TestWebsiteKeyIsLive( t *testing.T ) {
	public , _ , err := MakeWebsiteKey()
	if err != nil { t.Fatal( err ) }
	started , edited := &File{} , &File{}
	edited.Website.Key = public
	if next := liveConfig( &Config{} , started , edited ); next.WebsiteKey != public { t.Fatalf( "after a reload the running key is %q , want %q" , next.WebsiteKey , public ) }
}
