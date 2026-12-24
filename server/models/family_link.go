package models

import (
	errors "errors"
	time "time"

	db "github.com/8529398670/MastersClosetTracker/server/db"
)

// A family link is what the public website shows a family that opens the link
// on their ticket, and what they changed there. An unlocked laptop seals the
// card, the family's phone seals the edit, and the key of both is in the link,
// after the "#", which no browser sends. So the server has ciphertext and an id
// that says nothing about whose it is (static/js/closet/phone_code.js).
//
// Nothing here is the closet's record: an edit changes that only once someone
// at the desk accepts it.

// FamilyLinkMaxBytes is the largest a card or an edit may be, sealed.
const FamilyLinkMaxBytes = 8 * 1024

var ErrFamilyLinkNotFound = errors.New( "no such link" )

type FamilyLink struct {
	ID   string `json:"id"`
	Card string `json:"card"`
	// Mark is the same for the same card, so that a laptop sends only cards
	// that changed.
	Mark string `json:"mark"`
	// Edit is empty once the desk answered it. EditVersion goes on counting.
	Edit        string    `json:"edit"`
	EditVersion int64     `json:"edit_version"`
	CardAt      time.Time `json:"card_at"`
	EditAt      time.Time `json:"edit_at"`
}

// FamilyCard is a card to keep. Answers is the version of the edit that the
// desk answered with it, or 0: a newer edit stays.
type FamilyCard struct {
	ID      string
	Card    string
	Mark    string
	Answers int64
}

func getFamilyLink( tx *db.Tx , id string ) ( link FamilyLink , err error ) {
	if err = tx.Get( db.BucketFamilyLinks , []byte( id ) , &link ); errors.Is( err , db.ErrNotFound ) { err = ErrFamilyLinkNotFound }
	return
}

func GetFamilyLink( store *db.Store , id string ) ( link FamilyLink , err error ) {
	err = store.Read( func( tx *db.Tx ) ( tx_err error ) {
		link , tx_err = getFamilyLink( tx , id )
		return
	} )
	return
}

func ListFamilyLinks( store *db.Store ) ( links []FamilyLink , err error ) {
	links = []FamilyLink{}
	err = store.Read( func( tx *db.Tx ) error {
		return tx.Range( db.BucketFamilyLinks , nil , func( _ []byte , open func( any ) error ) ( more bool , tx_err error ) {
			var link FamilyLink
			if tx_err = open( &link ); tx_err != nil { return }
			links = append( links , link )
			more = true
			return
		} )
	} )
	return
}

// PutFamilyCards keeps cards and forgets the links in remove, edits included.
func PutFamilyCards( store *db.Store , cards []FamilyCard , remove []string , now time.Time ) ( err error ) {
	return store.Write( func( tx *db.Tx ) ( tx_err error ) {
		for _ , card := range cards {
			link , found_err := getFamilyLink( tx , card.ID )
			if found_err != nil && errors.Is( found_err , ErrFamilyLinkNotFound ) == false { return found_err }
			link.ID , link.Card , link.Mark , link.CardAt = card.ID , card.Card , card.Mark , now
			if card.Answers != 0 && card.Answers == link.EditVersion { link.Edit = "" }
			if tx_err = tx.Put( db.BucketFamilyLinks , []byte( card.ID ) , &link ); tx_err != nil { return }
		}
		for _ , id := range remove {
			if tx_err = tx.Delete( db.BucketFamilyLinks , []byte( id ) ); tx_err != nil { return }
		}
		return
	} )
}

// PassLookMaxBytes is the largest a look may be: its picture is most of it
// (PICTURE_MAX in static/js/closet/look.js).
const PassLookMaxBytes = 64 * 1024

const metaPassLookKey = "pass_look"

// PassLook is how QR codes look, as JSON, or empty before an admin's laptop
// sent it. It is one of the closet's settings, which are sealed, so the
// website gets this copy. Every family's phone sees it: it is no secret.
func PassLook( store *db.Store ) ( look string , err error ) {
	err = store.Get( db.BucketMeta , []byte( metaPassLookKey ) , &look )
	if errors.Is( err , db.ErrNotFound ) { err = nil }
	return
}

func SetPassLook( store *db.Store , look string ) ( err error ) {
	err = store.Put( db.BucketMeta , []byte( metaPassLookKey ) , look )
	return
}

// SetFamilyEdit keeps what a family changed, in place of what they sent
// before. Only for a link that has a card, so nobody can fill the database.
func SetFamilyEdit( store *db.Store , id string , edit string , now time.Time ) ( err error ) {
	return store.Write( func( tx *db.Tx ) ( tx_err error ) {
		link , tx_err := getFamilyLink( tx , id )
		if tx_err != nil { return }
		link.Edit , link.EditAt = edit , now
		link.EditVersion++
		return tx.Put( db.BucketFamilyLinks , []byte( id ) , &link )
	} )
}
