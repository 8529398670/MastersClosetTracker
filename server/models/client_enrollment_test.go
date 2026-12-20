package models

import (
	errors "errors"
	strings "strings"
	testing "testing"
	time "time"

	db "github.com/8529398670/MastersClosetTracker/server/db"
)

func enrollmentRows( t *testing.T , store *db.Store ) ( rows []*ClientEnrollment ) {
	t.Helper()
	err := store.ForEach( db.BucketClientEnrollments , func() any { return &ClientEnrollment{} } ,
		func( key []byte , item any ) bool {
			rows = append( rows , item.( *ClientEnrollment ) )
			return true
		} )
	if err != nil { t.Fatal( err ) }
	return
}

// issued makes an enrollment and fetches it, answering its token and PIN.
func issued( t *testing.T , store *db.Store , user_id uint64 , os_key string , ttl time.Duration ) ( token string , pin string ) {
	t.Helper()
	link , pin , info , err := IssueClientEnrollment( store , user_id , os_key , ttl )
	if err != nil || info.OS != os_key || len( pin ) != 4 { t.Fatalf( "%v %+v %q" , err , info , pin ) }
	token , fetched_os , err := FetchClientEnrollment( store , link )
	if err != nil || fetched_os != os_key || token == "" { t.Fatalf( "fetch: %v %q" , err , fetched_os ) }
	if _ , _ , err = FetchClientEnrollment( store , link ); !errors.Is( err , ErrClientEnrollmentInvalid ) { t.Fatalf( "fetched twice: %v" , err ) }
	return
}

func TestAnEnrollmentWorksOnceWithItsPin( t *testing.T ) {
	store := testStore( t )
	user , _ := CreateUser( store , "Ana" , RoleUser )
	link , pin , info , err := IssueClientEnrollment( store , user.ID , "windows" , ClientEnrollmentTTL )
	if err != nil || info.OS != "windows" || info.Fetched { t.Fatalf( "%v %+v" , err , info ) }
	if until := time.Until( info.ExpiresAt ); until < 6*24*time.Hour || until > 7*24*time.Hour { t.Fatalf( "expires in %v" , until ) }
	// The link is not the token.
	if _ , _ , _ , err = RedeemClientEnrollment( store , link , pin , "x" ); !errors.Is( err , ErrClientEnrollmentInvalid ) { t.Fatalf( "the link signed in: %v" , err ) }
	token , _ , err := FetchClientEnrollment( store , link )
	if err != nil { t.Fatal( err ) }
	if list , _ := ListClientEnrollments( store , user.ID ); len( list ) != 1 || !list[ 0 ].Fetched { t.Fatalf( "%+v" , list ) }

	owner_id , session , _ , err := RedeemClientEnrollment( store , token , pin , "Front desk" )
	if err != nil || owner_id != user.ID || session == "" { t.Fatalf( "%v %d %q" , err , owner_id , session ) }
	loaded , found := LoadSession( store , session )
	if loaded == nil || found.ID != user.ID || loaded.Label != "Laptop client (Front desk)" { t.Fatalf( "the session: %+v" , loaded ) }
	// Permanent: it outlives any session ttl, and using it never moves its end.
	if !loaded.Permanent || time.Until( loaded.ExpiresAt ) < 50*365*24*time.Hour { t.Fatalf( "not permanent: %+v" , loaded ) }
	if TouchSession( store , loaded , time.Hour , 2*time.Hour ) { t.Error( "using a permanent session moved its end" ) }
	if again , _ := LoadSession( store , session ); again == nil || time.Until( again.ExpiresAt ) < 50*365*24*time.Hour { t.Error( "the permanent session was shortened" ) }

	if _ , _ , _ , err = RedeemClientEnrollment( store , token , pin , "Front desk" ); !errors.Is( err , ErrClientEnrollmentInvalid ) {
		t.Fatalf( "a spent token let someone in: %v" , err )
	}
	if list , _ := ListClientEnrollments( store , user.ID ); len( list ) != 0 { t.Fatalf( "a spent token is still listed: %+v" , list ) }
}

func TestWrongPinsAreCountedAndTheLastSpendsIt( t *testing.T ) {
	store := testStore( t )
	user , _ := CreateUser( store , "Ana" , RoleUser )
	token , pin := issued( t , store , user.ID , "linux" , time.Hour )
	wrong := "0000"
	if pin == wrong { wrong = "1111" }
	for want := ClientPinTries - 1 ; want >= 1 ; want-- {
		_ , session , left , err := RedeemClientEnrollment( store , token , wrong , "x" )
		if !errors.Is( err , ErrClientEnrollmentPin ) || left != want || session != "" { t.Fatalf( "%v %d" , err , left ) }
	}
	if _ , _ , _ , err := RedeemClientEnrollment( store , token , wrong , "x" ); !errors.Is( err , ErrClientEnrollmentInvalid ) { t.Fatalf( "the last try: %v" , err ) }
	if _ , _ , _ , err := RedeemClientEnrollment( store , token , pin , "x" ); !errors.Is( err , ErrClientEnrollmentInvalid ) { t.Fatalf( "the PIN after the tries: %v" , err ) }
}

func TestAnExpiredEnrollmentIsRefusedAndPurged( t *testing.T ) {
	store := testStore( t )
	user , _ := CreateUser( store , "Ana" , RoleUser )
	link , _ , _ , err := IssueClientEnrollment( store , user.ID , "linux" , -time.Minute )
	if err != nil { t.Fatal( err ) }
	if _ , _ , err = FetchClientEnrollment( store , link ); !errors.Is( err , ErrClientEnrollmentInvalid ) {
		t.Fatalf( "an expired link fetched: %v" , err )
	}
	live , pin := issued( t , store , user.ID , "linux" , time.Hour )
	if removed , err := PurgeClientEnrollments( store ); err != nil || removed != 1 { t.Fatalf( "purged %d: %v" , removed , err ) }
	if _ , _ , _ , err = RedeemClientEnrollment( store , live , pin , "x" ); err != nil { t.Fatalf( "the purge took a live token: %v" , err ) }
}

func TestOnlyHashesAreStored( t *testing.T ) {
	store := testStore( t )
	user , _ := CreateUser( store , "Ana" , RoleUser )
	token , pin := issued( t , store , user.ID , "macos-arm64" , time.Hour )
	secret := token[ strings.Index( token , "." )+1: ]
	rows := enrollmentRows( t , store )
	if len( rows ) != 1 { t.Fatalf( "%d rows" , len( rows ) ) }
	if rows[ 0 ].SecretHash == secret || strings.Contains( rows[ 0 ].SecretHash , secret ) || strings.Contains( rows[ 0 ].PinHash , pin ) { t.Fatal( "a secret is stored" ) }
	if rows[ 0 ].SecretHash == "" || rows[ 0 ].FetchHash != "" || rows[ 0 ].UserID != user.ID || rows[ 0 ].OS != "macos-arm64" || rows[ 0 ].CreatedAt.IsZero() { t.Fatalf( "%+v" , rows[ 0 ] ) }
	// A wrong secret under the right id is refused and spends no try.
	wrong := token[ :strings.Index( token , "." )+1 ] + "nope"
	if _ , _ , _ , err := RedeemClientEnrollment( store , wrong , pin , "x" ); !errors.Is( err , ErrClientEnrollmentInvalid ) { t.Fatalf( "a wrong secret: %v" , err ) }
	if rows = enrollmentRows( t , store ); rows[ 0 ].Tries != 0 { t.Fatalf( "a wrong secret spent a try: %+v" , rows[ 0 ] ) }
	if _ , _ , _ , err := RedeemClientEnrollment( store , token , pin , "x" ); err != nil { t.Fatalf( "the real one after a wrong guess: %v" , err ) }
}

func TestAnEnrollmentDoesNotCancelALoginLink( t *testing.T ) {
	store := testStore( t )
	user , _ := CreateUser( store , "Ana" , RoleUser )
	link , err := IssueLoginToken( store , user.ID , time.Hour )
	if err != nil { t.Fatal( err ) }
	if _ , _ , _ , err = IssueClientEnrollment( store , user.ID , "windows" , time.Hour ); err != nil { t.Fatal( err ) }
	redeemOK( t , store , link )
}

func TestAnEnrollmentForADisabledAccountIsRefused( t *testing.T ) {
	store := testStore( t )
	user , _ := CreateUser( store , "Ana" , RoleUser )
	credential , pin := issued( t , store , user.ID , "windows" , time.Hour )
	link , _ , _ , _ := IssueClientEnrollment( store , user.ID , "windows" , time.Hour )
	if err := SetUserDisabled( store , user.ID , true ); err != nil { t.Fatal( err ) }
	if _ , _ , _ , err := RedeemClientEnrollment( store , credential , pin , "x" ); !errors.Is( err , ErrClientEnrollmentInvalid ) { t.Fatalf( "%v" , err ) }
	if _ , _ , err := FetchClientEnrollment( store , link ); !errors.Is( err , ErrClientEnrollmentInvalid ) { t.Fatalf( "fetched: %v" , err ) }
}

func TestRevokingAnEnrollment( t *testing.T ) {
	store := testStore( t )
	ana , _ := CreateUser( store , "Ana" , RoleUser )
	bea , _ := CreateUser( store , "Bea" , RoleUser )
	credential , pin := issued( t , store , ana.ID , "windows" , time.Hour )
	info := listedEnrollments( t , store , ana.ID )[ 0 ]
	if err := RevokeClientEnrollment( store , bea.ID , info.ID ); !errors.Is( err , ErrClientEnrollmentNotFound ) { t.Fatalf( "someone else's: %v" , err ) }
	if err := RevokeClientEnrollment( store , ana.ID , info.ID ); err != nil { t.Fatal( err ) }
	if _ , _ , _ , err := RedeemClientEnrollment( store , credential , pin , "x" ); !errors.Is( err , ErrClientEnrollmentInvalid ) { t.Fatalf( "a revoked token: %v" , err ) }
}

func listedEnrollments( t *testing.T , store *db.Store , user_id uint64 ) ( list []ClientEnrollmentInfo ) {
	t.Helper()
	list , err := ListClientEnrollments( store , user_id )
	if err != nil || len( list ) == 0 { t.Fatalf( "%v %v" , err , list ) }
	return
}

func TestClientSessionLabel( t *testing.T ) {
	if label := ClientSessionLabel( "  Desk\x00 2\n " ); label != "Laptop client (Desk 2)" { t.Fatalf( "%q" , label ) }
	if label := ClientSessionLabel( strings.Repeat( "a" , 200 ) ); len( label ) != len( "Laptop client ()" )+ClientNameMax || len( label ) > sessionLabelMax { t.Fatalf( "%q" , label ) }
	if label := ClientSessionLabel( "" ); label != "Laptop client" { t.Fatalf( "%q" , label ) }
}
