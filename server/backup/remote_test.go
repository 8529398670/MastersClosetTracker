package backup

import (
	base64 "encoding/base64"
	fmt "fmt"
	os "os"
	filepath "path/filepath"
	strings "strings"
	testing "testing"
	time "time"

	client "github.com/8529398670/E2EEDB/client"

	config "github.com/8529398670/MastersClosetTracker/server/config"
	instances "github.com/8529398670/MastersClosetTracker/server/instances"
	models "github.com/8529398670/MastersClosetTracker/server/models"
)

// TestRemoteSurplus: with a copy every hour for ten days, what stays is the
// newest three and the newest of each of the last seven days, and fewer when
// they would not fit.
func TestRemoteSurplus( t *testing.T ) {
	at := time.Date( 2026 , 3 , 10 , 12 , 30 , 0 , 0 , time.UTC )
	copies := []RemoteCopy{}
	for hour := range 240 {
		copies = append( copies , RemoteCopy{ ID: fmt.Sprint( hour ) , CreatedAt: at.Add( -time.Duration( hour ) * time.Hour ) , File: client.File{ Size: 10 } } )
	}
	left := func( room int64 ) ( ids string ) {
		gone := map[string]bool{}
		for _ , kept := range remoteSurplus( copies , at , room ) { gone[ kept.ID ] = true }
		for _ , kept := range copies { if gone[ kept.ID ] == false { ids += kept.ID + " " } }
		return strings.TrimSpace( ids )
	}
	if got := left( 0 ); got != "0 1 2 13 37 61 85 109 133 157" { t.Errorf( "with room for all: %s" , got ) }
	if got := left( 45 ); got != "0 1 2 13" { t.Errorf( "with room for four: %s" , got ) }
	if got := left( 1 ); got != "0" { t.Errorf( "with no room: %s" , got ) }
}

// testDeployment is a server's files, with one instance that has a closet.
func testDeployment( t *testing.T ) ( cfg *config.Config , manager *instances.Manager , iid string ) {
	t.Helper()
	home := t.TempDir()
	cfg = &config.Config{
		ProjectName: "Test" , AppDir: home , DatabasePath: filepath.Join( home , "app.db" ) , StorageDir: filepath.Join( home , "storage" ) ,
		ConfigFile: filepath.Join( home , "config.yaml" ) , SecretKey: strings.Repeat( "ab" , 32 ) , EncryptAtRest: true ,
		Backups: config.BackupsConfig{ Dir: filepath.Join( home , "backups" ) } ,
	}
	if err := os.WriteFile( cfg.ConfigFile , nil , 0o600 ); err != nil { t.Fatal( err ) }
	manager , err := instances.Open( cfg )
	if err != nil { t.Fatal( err ) }
	instance , err := manager.Create( "Test" )
	if err != nil { t.Fatal( err ) }
	return cfg , manager , instance.IID
}

const testLock = `{"parent":"closet","by":"AAAAAAAAAAAAAAAAAAAAAA==","key_id":"AAAAAAAAAAAAAAAAAAAAAA==","epoch":1,"nonce_r":"%s","read":"%s","nonce_w":"%s","write":"%s","sig":"%s"}`

func feedOf( t *testing.T , manager *instances.Manager , iid string ) ( feed string ) {
	t.Helper()
	store , release , err := manager.Acquire( iid )
	if err != nil { t.Fatal( err ) }
	defer release()
	state , err := models.GetClosetState( store )
	if err != nil { t.Fatal( err ) }
	return state.Feed
}

// TestRestoreGivesAFreshFeed: a laptop must not go on from change numbers the
// restored database will hand out again. Both ways of restoring do it.
func TestRestoreGivesAFreshFeed( t *testing.T ) {
	cfg , manager , iid := testDeployment( t )
	store , release , err := manager.Acquire( iid )
	if err != nil { t.Fatal( err ) }
	zeros := func( size int ) string { return base64.StdEncoding.EncodeToString( make( []byte , size ) ) }
	lock , locks := fmt.Sprintf( testLock , zeros( 24 ) , zeros( 80 ) , zeros( 24 ) , zeros( 48 ) , zeros( 64 ) ) , map[string]string{}
	for _ , collection := range models.ClosetCollections { locks[ collection ] = lock }
	if _ , err = models.CreateCloset( store , locks ); err != nil { t.Fatal( err ) }
	release()
	first := feedOf( t , manager , iid )

	export := filepath.Join( t.TempDir() , "export.tar.gz" )
	out , err := os.Create( export )
	if err != nil { t.Fatal( err ) }
	if _ , err = ExportInstance( manager , cfg , iid , false , t.TempDir() , out ); err != nil { t.Fatal( err ) }
	out.Close()
	if _ , err = RestoreInstance( manager , cfg , InstanceRestoreOptions{ From: export } ); err != nil { t.Fatal( err ) }
	second := feedOf( t , manager , iid )
	if second == first || second == "" { t.Error( "RestoreInstance kept the feed" ) }

	made , err := Create( manager , cfg , Options{ Out: t.TempDir() , IncludeKey: true } )
	if err != nil { t.Fatal( err ) }
	manager.Close()
	// On another machine, with a key of its own.
	cfg.SecretKey = strings.Repeat( "cd" , 32 )
	result , err := Restore( cfg , RestoreOptions{ From: made.Path } )
	if err != nil || result.Rekeyed == false { t.Fatalf( "%+v %v" , result , err ) }
	if manager , err = instances.Open( cfg ); err != nil { t.Fatal( err ) }
	defer manager.Close()
	if third := feedOf( t , manager , iid ); third == second || third == "" { t.Error( "Restore kept the feed" ) }
}
