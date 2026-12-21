package models

import (
	testing "testing"
	time "time"

	db "github.com/8529398670/MastersClosetTracker/server/db"
)

func TestAClientInstallTokenIsSpentOnce( t *testing.T ) {
	store := testStore( t )
	install , token , err := MintClientInstall( store , 7 )
	if err != nil { t.Fatal( err ) }
	if token.ExpiresAt == nil || token.ExpiresAt.Sub( token.CreatedAt ) != ClientInstallTTL { t.Fatalf( "expiry: %v" , token.ExpiresAt ) }
	if LoadClientToken( store , install ) == nil { t.Fatal( "a new install token does not load" ) }
	if LoadClientToken( store , install + "x" ) != nil { t.Fatal( "a wrong secret loads" ) }

	helper , made , err := RegisterClientHelper( store , install , " front\x00desk " , "" )
	if err != nil { t.Fatal( err ) }
	if made.Kind != ClientTokenHelper || made.CreatedBy != 7 || made.Name != "frontdesk" || made.ExpiresAt != nil { t.Fatalf( "%+v" , made ) }
	if LoadClientToken( store , install ) != nil { t.Error( "a spent install token loads" ) }
	if _ , _ , err = RegisterClientHelper( store , install , "" , "" ); err != ErrClientTokenDead { t.Errorf( "spent twice: %v" , err ) }
	if _ , _ , err = RegisterClientHelper( store , helper , "" , "" ); err != ErrClientTokenDead { t.Errorf( "a helper token registered: %v" , err ) }

	loaded := LoadClientToken( store , helper )
	if loaded == nil || loaded.LastUsedAt == nil { t.Fatal( "the helper token does not load, or its use is not kept" ) }
	if _ , err = RevokeClientHelper( store , made.ID ); err != nil { t.Fatal( err ) }
	if LoadClientToken( store , helper ) != nil { t.Error( "a revoked helper loads" ) }
	if _ , err = RevokeClientHelper( store , token.ID ); err != db.ErrNotFound { t.Errorf( "revoked an install token as a helper: %v" , err ) }
}

func TestReplacingAClientHelperRevokesTheOld( t *testing.T ) {
	store := testStore( t )
	first_install , _ , _ := MintClientInstall( store , 1 )
	first , _ , err := RegisterClientHelper( store , first_install , "a" , "" )
	if err != nil { t.Fatal( err ) }
	second_install , _ , _ := MintClientInstall( store , 1 )
	if _ , _ , err = RegisterClientHelper( store , second_install , "a" , first ); err != nil { t.Fatal( err ) }
	if LoadClientToken( store , first ) != nil { t.Error( "the replaced helper still works" ) }
	helpers , _ := ListClientHelpers( store )
	if len( helpers ) != 2 || helpers[ 0 ].RevokedAt != nil || helpers[ 1 ].RevokedAt == nil { t.Fatalf( "%+v" , helpers ) }
}

func TestClientHelpersAreCapped( t *testing.T ) {
	store := testStore( t )
	for range ClientHelpersMax {
		token , _ := newClientToken( ClientTokenHelper , 1 , "" )
		if err := store.Put( db.BucketClientTokens , []byte( token.ID ) , token ); err != nil { t.Fatal( err ) }
	}
	install , _ , _ := MintClientInstall( store , 1 )
	if _ , _ , err := RegisterClientHelper( store , install , "" , "" ); err != ErrClientHelperLimit { t.Fatalf( "past the cap: %v" , err ) }
	// The install token was not spent on a refusal.
	if LoadClientToken( store , install ) == nil { t.Error( "a refused register spent the install token" ) }
}

func TestDeadClientTokensArePurged( t *testing.T ) {
	store := testStore( t )
	old := time.Now().UTC().Add( -clientTokenRetention - time.Hour )
	recent := time.Now().UTC().Add( -time.Hour )
	for _ , token := range []*ClientToken{
		{ ID: "old-install" , Kind: ClientTokenInstall , ExpiresAt: &old },
		{ ID: "old-revoked" , Kind: ClientTokenHelper , RevokedAt: &old },
		{ ID: "recent-revoked" , Kind: ClientTokenHelper , RevokedAt: &recent },
		{ ID: "live" , Kind: ClientTokenHelper },
	} {
		if err := store.Put( db.BucketClientTokens , []byte( token.ID ) , token ); err != nil { t.Fatal( err ) }
	}
	removed , err := PurgeDeadClientTokens( store )
	if err != nil || removed != 2 { t.Fatalf( "%d %v" , removed , err ) }
}
