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

func TestAnEnrollmentWorksOnce( t *testing.T ) {
	store := testStore( t )
	user , _ := CreateUser( store , "Ana" , RoleUser )
	credential , info , err := IssueClientEnrollment( store , user.ID , "windows" , ClientEnrollmentTTL )
	if err != nil || info.OS != "windows" { t.Fatalf( "%v %+v" , err , info ) }
	if until := time.Until( info.ExpiresAt ); until < 6*24*time.Hour || until > 7*24*time.Hour { t.Fatalf( "expires in %v" , until ) }

	owner_id , session , err := RedeemClientEnrollment( store , credential , "Front desk" )
	if err != nil || owner_id != user.ID || session == "" { t.Fatalf( "%v %d %q" , err , owner_id , session ) }
	loaded , found := LoadSession( store , session )
	if loaded == nil || found.ID != user.ID || loaded.Label != "Laptop client (Front desk)" { t.Fatalf( "the session: %+v" , loaded ) }
	// Permanent: it outlives any session ttl, and using it never moves its end.
	if !loaded.Permanent || time.Until( loaded.ExpiresAt ) < 50*365*24*time.Hour { t.Fatalf( "not permanent: %+v" , loaded ) }
	if TouchSession( store , loaded , time.Hour , 2*time.Hour ) { t.Error( "using a permanent session moved its end" ) }
	if again , _ := LoadSession( store , session ); again == nil || time.Until( again.ExpiresAt ) < 50*365*24*time.Hour { t.Error( "the permanent session was shortened" ) }

	if _ , _ , err = RedeemClientEnrollment( store , credential , "Front desk" ); !errors.Is( err , ErrClientEnrollmentInvalid ) {
		t.Fatalf( "a spent token let someone in: %v" , err )
	}
	if list , _ := ListClientEnrollments( store , user.ID ); len( list ) != 0 { t.Fatalf( "a spent token is still listed: %+v" , list ) }
}

func TestAnExpiredEnrollmentIsRefusedAndPurged( t *testing.T ) {
	store := testStore( t )
	user , _ := CreateUser( store , "Ana" , RoleUser )
	credential , _ , err := IssueClientEnrollment( store , user.ID , "linux" , -time.Minute )
	if err != nil { t.Fatal( err ) }
	if _ , _ , err = RedeemClientEnrollment( store , credential , "x" ); !errors.Is( err , ErrClientEnrollmentInvalid ) {
		t.Fatalf( "an expired token let someone in: %v" , err )
	}
	live , _ , _ := IssueClientEnrollment( store , user.ID , "linux" , time.Hour )
	if removed , err := PurgeClientEnrollments( store ); err != nil || removed != 1 { t.Fatalf( "purged %d: %v" , removed , err ) }
	if _ , _ , err = RedeemClientEnrollment( store , live , "x" ); err != nil { t.Fatalf( "the purge took a live token: %v" , err ) }
}

func TestOnlyAHashOfTheTokenIsStored( t *testing.T ) {
	store := testStore( t )
	user , _ := CreateUser( store , "Ana" , RoleUser )
	credential , _ , _ := IssueClientEnrollment( store , user.ID , "macos-arm64" , time.Hour )
	secret := credential[ strings.Index( credential , "." )+1: ]
	rows := enrollmentRows( t , store )
	if len( rows ) != 1 { t.Fatalf( "%d rows" , len( rows ) ) }
	if rows[ 0 ].SecretHash == secret || strings.Contains( rows[ 0 ].SecretHash , secret ) { t.Fatal( "the secret is stored" ) }
	if rows[ 0 ].SecretHash == "" || rows[ 0 ].UserID != user.ID || rows[ 0 ].OS != "macos-arm64" || rows[ 0 ].CreatedAt.IsZero() { t.Fatalf( "%+v" , rows[ 0 ] ) }
	// A wrong secret under the right id is refused and spends nothing.
	wrong := credential[ :strings.Index( credential , "." )+1 ] + "nope"
	if _ , _ , err := RedeemClientEnrollment( store , wrong , "x" ); !errors.Is( err , ErrClientEnrollmentInvalid ) { t.Fatalf( "a wrong secret: %v" , err ) }
	if _ , _ , err := RedeemClientEnrollment( store , credential , "x" ); err != nil { t.Fatalf( "the real one after a wrong guess: %v" , err ) }
}

func TestAnEnrollmentDoesNotCancelALoginLink( t *testing.T ) {
	store := testStore( t )
	user , _ := CreateUser( store , "Ana" , RoleUser )
	link , err := IssueLoginToken( store , user.ID , time.Hour )
	if err != nil { t.Fatal( err ) }
	if _ , _ , err = IssueClientEnrollment( store , user.ID , "windows" , time.Hour ); err != nil { t.Fatal( err ) }
	redeemOK( t , store , link )
}

func TestAnEnrollmentForADisabledAccountIsRefused( t *testing.T ) {
	store := testStore( t )
	user , _ := CreateUser( store , "Ana" , RoleUser )
	credential , _ , _ := IssueClientEnrollment( store , user.ID , "windows" , time.Hour )
	if err := SetUserDisabled( store , user.ID , true ); err != nil { t.Fatal( err ) }
	if _ , _ , err := RedeemClientEnrollment( store , credential , "x" ); !errors.Is( err , ErrClientEnrollmentInvalid ) { t.Fatalf( "%v" , err ) }
}

func TestRevokingAnEnrollment( t *testing.T ) {
	store := testStore( t )
	ana , _ := CreateUser( store , "Ana" , RoleUser )
	bea , _ := CreateUser( store , "Bea" , RoleUser )
	credential , info , _ := IssueClientEnrollment( store , ana.ID , "windows" , time.Hour )
	if err := RevokeClientEnrollment( store , bea.ID , info.ID ); !errors.Is( err , ErrClientEnrollmentNotFound ) { t.Fatalf( "someone else's: %v" , err ) }
	if err := RevokeClientEnrollment( store , ana.ID , info.ID ); err != nil { t.Fatal( err ) }
	if _ , _ , err := RedeemClientEnrollment( store , credential , "x" ); !errors.Is( err , ErrClientEnrollmentInvalid ) { t.Fatalf( "a revoked token: %v" , err ) }
}

func TestClientSessionLabel( t *testing.T ) {
	if label := ClientSessionLabel( "  Desk\x00 2\n " ); label != "Laptop client (Desk 2)" { t.Fatalf( "%q" , label ) }
	if label := ClientSessionLabel( strings.Repeat( "a" , 200 ) ); len( label ) != len( "Laptop client ()" )+ClientNameMax || len( label ) > sessionLabelMax { t.Fatalf( "%q" , label ) }
	if label := ClientSessionLabel( "" ); label != "Laptop client" { t.Fatalf( "%q" , label ) }
}
