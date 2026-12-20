package models

import (
	bytes "bytes"
	base64 "encoding/base64"
	binary "encoding/binary"
	json "encoding/json"
	errors "errors"
	fmt "fmt"
	strings "strings"
	time "time"

	db "github.com/8529398670/MastersClosetTracker/server/db"
	encryption "github.com/8529398670/MastersClosetTracker/server/encryption"
)

// The closet's records, in this instance's own database. Every one was sealed
// in a browser: what is here is ids, sizes, times and ciphertext, and never
// the key that opens it. The format and the rules of syncing are E2EEDB's,
// whose browser client the page uses (static/js/closet/docs_*.js).
//
// Each write and delete takes the next change number, and the feed names what
// each number was last used for. A delete leaves a tombstone for
// ClosetTombstoneAge, so a laptop that was away hears about it. The feed has an
// id, which changes when the numbers go back: after a restore
// (FreshClosetFeed), and when the key is replaced.

const (
	// ClosetRoot is the collection whose key is the closet key. It holds no
	// records itself: the four collections' keys are wrapped by it.
	ClosetRoot = "closet"
	// ClosetMaxDocBytes is the largest one record may be, sealed.
	ClosetMaxDocBytes = 512 * 1024
	// ClosetTombstoneAge is how long a delete is remembered.
	ClosetTombstoneAge = 30 * 24 * time.Hour
	// closetStagedAge is when a key replacement nobody finished is dropped.
	closetStagedAge = 24 * time.Hour
	closetLockMaxBytes = 2048

	// A sealed record: 0x02, the 16-byte id of its collection's key, a nonce
	// (24), the ciphertext with its tag (16), and a signature (64).
	closetEnvelopeKind = 0x02
	closetEnvelopeMin  = 1 + 16 + 24 + 16 + 64
)

// ClosetCollections is where records may be.
var ClosetCollections = []string{ "clients" , "visits" , "day_tallies" , "settings" }

var (
	ErrClosetNotSetUp      = errors.New( "closet_not_set_up" )
	ErrClosetExists        = errors.New( "closet_exists" )
	ErrClosetBadLock       = errors.New( "bad_lock" )
	ErrClosetBadBody       = errors.New( "body must be a sealed record in base64" )
	ErrClosetTooLarge      = errors.New( "doc_too_large" )
	ErrClosetNotFound      = errors.New( "no such document" )
	ErrClosetStaleKey      = errors.New( "stale_key" )
	ErrClosetFeedChanged   = errors.New( "feed_changed" )
	ErrClosetSyncExpired   = errors.New( "sync_expired" )
	ErrClosetNotReplacing  = errors.New( "not_replacing" )
	errClosetNotApplied    = errors.New( "closet: batch not applied" )
)

// ClosetConflict is a write whose if_version no longer holds.
type ClosetConflict struct {
	Current int64
	Live    bool
}

func ( conflict *ClosetConflict ) Error() string { return "version_conflict" }

// ClosetKeys is one set of the closet's keys, as the server knows them: each
// collection's lockbox, and the id of the closet key that opens them.
type ClosetKeys struct {
	KeyID string            `json:"key_id"`
	Locks map[string]string `json:"locks"`
	At    time.Time         `json:"at"`
}

// ClosetState is the closet's one record about itself.
type ClosetState struct {
	ClosetKeys
	Feed string `json:"feed"`
	Seq  int64  `json:"seq"`
	// Horizon is the newest change number a purge dropped a delete of.
	Horizon int64 `json:"horizon"`
	// Next is the keys a replacement under way is sealing with.
	Next *ClosetKeys `json:"next,omitempty"`
}

var closetStateKey = []byte( "state" )

// ClosetDoc is one record, or its tombstone (Deleted, with no Body).
type ClosetDoc struct {
	Collection string    `json:"collection"`
	ID         string    `json:"id"`
	Version    int64     `json:"version"`
	Seq        int64     `json:"seq"`
	UpdatedAt  time.Time `json:"updated_at"`
	Size       int       `json:"size"`
	Deleted    bool      `json:"deleted,omitempty"`
	// Body is the envelope in base64, as it came and as it goes out.
	Body string `json:"body,omitempty"`
}

// ClosetOp is one write or delete. Refused is why the caller already turned
// it down: it is not tried, and answered with that.
type ClosetOp struct {
	Delete     bool
	Collection string
	ID         string
	Body       string
	IfVersion  *int64
	Refused    error
}

// ClosetOpResult is what became of a ClosetOp. Repeated: it was already done
// by an earlier send of the same request, and nothing was written.
type ClosetOpResult struct {
	Doc      ClosetDoc
	Repeated bool
	Err      error
}

type closetStaged struct {
	Version int64  `json:"version"`
	Body    string `json:"body"`
}

func closetPlace( collection string , id string ) []byte { return []byte( collection + "/" + id ) }

func closetSeqKey( seq int64 ) []byte { return binary.BigEndian.AppendUint64( nil , uint64( seq ) ) }

// closetLockbox is a lockbox's shape. The server cannot open one, but it has
// to be able to say whose key it needs and which it holds.
type closetLockbox struct {
	Parent string `json:"parent"`
	By     string `json:"by"`
	KeyID  string `json:"key_id"`
	Epoch  uint64 `json:"epoch"`
	NonceR string `json:"nonce_r"`
	Read   string `json:"read"`
	NonceW string `json:"nonce_w"`
	Write  string `json:"write"`
	Sig    string `json:"sig"`
}

func parseClosetLock( text string ) ( box closetLockbox , ok bool ) {
	if len( text ) > closetLockMaxBytes { return }
	decoder := json.NewDecoder( strings.NewReader( text ) )
	decoder.DisallowUnknownFields()
	if decoder.Decode( &box ) != nil || decoder.More() || box.Parent != ClosetRoot || box.Epoch == 0 { return }
	for _ , field := range []struct { text string; size int }{
		{ box.By , 16 } , { box.KeyID , 16 } , { box.NonceR , 24 } , { box.Read , 80 } , { box.NonceW , 24 } , { box.Write , 48 } , { box.Sig , 64 } ,
	} {
		raw , err := base64.StdEncoding.Strict().DecodeString( field.text )
		if err != nil || len( raw ) != field.size { return }
	}
	ok = true
	return
}

// newClosetKeys checks that locks is a lockbox for each collection, all of
// them wrapped by one closet key.
func newClosetKeys( locks map[string]string ) ( keys ClosetKeys , err error ) {
	err = ErrClosetBadLock
	if len( locks ) != len( ClosetCollections ) { return }
	for _ , collection := range ClosetCollections {
		box , ok := parseClosetLock( locks[ collection ] )
		if ok == false || ( keys.KeyID != "" && box.By != keys.KeyID ) { return }
		keys.KeyID = box.By
	}
	keys.Locks , keys.At = locks , time.Now().UTC()
	err = nil
	return
}

// holds is nil when body is a record sealed with collection's key in keys.
func ( keys ClosetKeys ) holds( collection string , body string ) ( size int , err error ) {
	raw , decode_err := base64.StdEncoding.Strict().DecodeString( body )
	if decode_err != nil || len( raw ) < closetEnvelopeMin || raw[ 0 ] != closetEnvelopeKind {
		err = ErrClosetBadBody
		return
	}
	if size = len( raw ); size > ClosetMaxDocBytes {
		err = ErrClosetTooLarge
		return
	}
	box , _ := parseClosetLock( keys.Locks[ collection ] )
	if box.KeyID != base64.StdEncoding.EncodeToString( raw[ 1:17 ] ) { err = ErrClosetStaleKey }
	return
}

// closetState is ErrClosetNotSetUp while this instance has no closet.
func closetState( tx *db.Tx ) ( state *ClosetState , err error ) {
	state = &ClosetState{}
	if err = tx.Get( db.BucketCloset , closetStateKey , state ); errors.Is( err , db.ErrNotFound ) { err = ErrClosetNotSetUp }
	return
}

// GetClosetState is ErrClosetNotSetUp while this instance has no closet.
func GetClosetState( store *db.Store ) ( state *ClosetState , err error ) {
	err = store.Read( func( tx *db.Tx ) ( tx_err error ) {
		state , tx_err = closetState( tx )
		return
	} )
	return
}

// CreateCloset starts this instance's closet, empty. There is only ever one:
// another would leave the records under keys nobody is given.
func CreateCloset( store *db.Store , locks map[string]string ) ( state *ClosetState , err error ) {
	keys , err := newClosetKeys( locks )
	if err != nil { return }
	err = store.Write( func( tx *db.Tx ) ( tx_err error ) {
		_ , tx_err = closetState( tx )
		if tx_err == nil { return ErrClosetExists }
		if errors.Is( tx_err , ErrClosetNotSetUp ) == false { return }
		state = &ClosetState{ ClosetKeys: keys , Feed: encryption.GenerateURLToken( 16 ) }
		return tx.Put( db.BucketCloset , closetStateKey , state )
	} )
	return
}

// closetGet is the record at collection/id, live or deleted.
func closetGet( tx *db.Tx , place []byte ) ( doc ClosetDoc , found bool , err error ) {
	for _ , bucket := range []string{ db.BucketClosetDocs , db.BucketClosetTombs } {
		err = tx.Get( bucket , place , &doc )
		if errors.Is( err , db.ErrNotFound ) { err = nil; continue }
		found = err == nil
		return
	}
	return
}

// closetPut writes doc at the next change number and takes the place out of
// wherever it was before.
func closetPut( tx *db.Tx , state *ClosetState , doc *ClosetDoc , before ClosetDoc , found bool ) ( err error ) {
	place := closetPlace( doc.Collection , doc.ID )
	state.Seq++
	doc.Seq = state.Seq
	// A record's first version is its change number, not 1: one made again
	// after its tombstone was purged then starts above every version the old
	// one had, so a stale if_version never matches it.
	doc.Version = before.Version + 1
	if found == false { doc.Version = doc.Seq }
	if found {
		if err = tx.Delete( db.BucketClosetFeed , closetSeqKey( before.Seq ) ); err != nil { return }
	}
	into , out_of := db.BucketClosetDocs , db.BucketClosetTombs
	if doc.Deleted { into , out_of = out_of , into }
	if found && before.Deleted != doc.Deleted {
		if err = tx.Delete( out_of , place ); err != nil { return }
	}
	if err = tx.Put( into , place , doc ); err != nil { return }
	err = tx.Put( db.BucketClosetFeed , closetSeqKey( doc.Seq ) , string( place ) )
	return
}

// closetApply runs one op. refused is an answer to it, with nothing written;
// err is a failure of the database.
//
// An op sent again because its answer was lost is known by what it left: the
// same ciphertext, which no second sealing ever gives, or the tombstone one
// version past the one it was to delete.
func closetApply( tx *db.Tx , state *ClosetState , op ClosetOp , now time.Time ) ( result ClosetOpResult , err error ) {
	if result.Err = op.Refused; result.Err != nil { return }
	before , found , err := closetGet( tx , closetPlace( op.Collection , op.ID ) )
	if err != nil { return }
	live := found && before.Deleted == false
	holds := op.IfVersion == nil || ( *op.IfVersion == 0 && live == false ) || ( *op.IfVersion > 0 && live && before.Version == *op.IfVersion )
	conflict := &ClosetConflict{ Current: before.Version , Live: live }
	if live == false { conflict.Current = 0 }
	doc := ClosetDoc{ Collection: op.Collection , ID: op.ID , UpdatedAt: now , Deleted: op.Delete }
	if op.Delete {
		switch {
		case found && before.Deleted && op.IfVersion != nil && before.Version == *op.IfVersion + 1:
			result.Doc , result.Repeated = before , true
			return
		case live == false:
			result.Err = ErrClosetNotFound
			return
		case holds == false:
			result.Err = conflict
			return
		}
	} else {
		if live && holds == false && before.Body == op.Body {
			result.Doc , result.Repeated = before , true
			return
		}
		if doc.Size , result.Err = state.holds( op.Collection , op.Body ); result.Err != nil { return }
		if holds == false {
			result.Err = conflict
			return
		}
		doc.Body = op.Body
	}
	err = closetPut( tx , state , &doc , before , found )
	result.Doc = doc
	return
}

// ClosetBatch runs ops in order in one transaction. A refused one changes
// nothing and does not stop the rest, unless atomic is set: then one refusal
// means none is applied, and applied is false. if_feed, when not "", is the
// feed they were made against: ErrClosetFeedChanged when it is another now.
func ClosetBatch( store *db.Store , ops []ClosetOp , if_feed string , atomic bool ) ( results []ClosetOpResult , applied bool , err error ) {
	now := time.Now().UTC().Truncate( time.Millisecond )
	results = make( []ClosetOpResult , len( ops ) )
	err = store.Write( func( tx *db.Tx ) ( tx_err error ) {
		state , tx_err := closetState( tx )
		if tx_err != nil { return }
		if if_feed != "" && if_feed != state.Feed { return ErrClosetFeedChanged }
		refused := false
		before := state.Seq
		for index , op := range ops {
			if results[ index ] , tx_err = closetApply( tx , state , op , now ); tx_err != nil { return }
			if results[ index ].Err != nil { refused = true }
		}
		if atomic && refused { return errClosetNotApplied }
		if state.Seq != before { tx_err = tx.Put( db.BucketCloset , closetStateKey , state ) }
		return
	} )
	applied = err == nil
	if errors.Is( err , errClosetNotApplied ) { err = nil }
	return
}

// ClosetGet is the live records at places, nil for one that is not there.
func ClosetGet( store *db.Store , places [][2]string ) ( docs []*ClosetDoc , err error ) {
	err = store.Read( func( tx *db.Tx ) ( tx_err error ) {
		if _ , tx_err = closetState( tx ); tx_err != nil { return }
		for _ , place := range places {
			doc , found , get_err := closetGet( tx , closetPlace( place[ 0 ] , place[ 1 ] ) )
			if get_err != nil { return get_err }
			if found == false || doc.Deleted { docs = append( docs , nil ); continue }
			docs = append( docs , &doc )
		}
		return
	} )
	return
}

// closetEach visits a collection's records in id order.
func closetEach( tx *db.Tx , collection string , visit func( key []byte , open func( any ) error ) ( bool , error ) ) ( err error ) {
	prefix := closetPlace( collection , "" )
	err = tx.Range( db.BucketClosetDocs , prefix , func( key []byte , open func( any ) error ) ( bool , error ) {
		if bytes.HasPrefix( key , prefix ) == false { return false , nil }
		return visit( key , open )
	} )
	return
}

// ClosetList is one page of a collection, by id, and how many it holds. The
// page ends early once its bodies add up to max_bytes, but always has one.
func ClosetList( store *db.Store , collection string , offset int , limit int , max_bytes int ) ( docs []ClosetDoc , total int , err error ) {
	err = store.Read( func( tx *db.Tx ) ( tx_err error ) {
		if _ , tx_err = closetState( tx ); tx_err != nil { return }
		used , full := 0 , false
		return closetEach( tx , collection , func( _ []byte , open func( any ) error ) ( more bool , visit_err error ) {
			total++
			more = true
			if total <= offset || full { return }
			var doc ClosetDoc
			if visit_err = open( &doc ); visit_err != nil { return }
			if len( docs ) == limit || ( len( docs ) > 0 && used + doc.Size > max_bytes ) { full = true; return }
			used += doc.Size
			docs = append( docs , doc )
			return
		} )
	} )
	return
}

// ClosetPage is one page of the change feed.
type ClosetPage struct {
	Feed string
	Docs []ClosetDoc
	More bool
}

// ClosetChanges is what changed after since, oldest first, deletes included.
// ErrClosetSyncExpired: deletes it never saw were purged, or it is ahead of
// this database, and has to start again from 0.
func ClosetChanges( store *db.Store , since int64 , limit int , max_bytes int ) ( page ClosetPage , err error ) {
	err = store.Read( func( tx *db.Tx ) ( tx_err error ) {
		state , tx_err := closetState( tx )
		if tx_err != nil { return }
		page.Feed = state.Feed
		if since > 0 && ( since < state.Horizon || since > state.Seq ) { return ErrClosetSyncExpired }
		used := 0
		return tx.Range( db.BucketClosetFeed , closetSeqKey( since + 1 ) , func( _ []byte , open func( any ) error ) ( more bool , visit_err error ) {
			var place string
			if visit_err = open( &place ); visit_err != nil { return }
			doc , found , visit_err := closetGet( tx , []byte( place ) )
			if visit_err != nil { return }
			if found == false { return false , fmt.Errorf( "closet: the feed names %q, which is not there" , place ) }
			if len( page.Docs ) == limit || ( len( page.Docs ) > 0 && used + doc.Size > max_bytes ) { page.More = true; return }
			used += doc.Size
			page.Docs = append( page.Docs , doc )
			return true , nil
		} )
	} )
	return
}

// ClosetCount is how many records a collection holds, and their sealed bytes.
type ClosetCount struct {
	Docs  int
	Bytes int64
}

// ClosetCounts is the ClosetCount of each collection.
func ClosetCounts( store *db.Store ) ( counts map[string]ClosetCount , err error ) {
	counts = map[string]ClosetCount{}
	err = store.Read( func( tx *db.Tx ) ( tx_err error ) {
		for _ , collection := range ClosetCollections {
			count := ClosetCount{}
			tx_err = closetEach( tx , collection , func( _ []byte , open func( any ) error ) ( bool , error ) {
				size := struct{ Size int `json:"size"` }{}
				if open_err := open( &size ); open_err != nil { return false , open_err }
				count.Docs++
				count.Bytes += int64( size.Size )
				return true , nil
			} )
			if tx_err != nil { return }
			counts[ collection ] = count
		}
		return
	} )
	return
}

// PurgeCloset drops deletes older than ClosetTombstoneAge, and a key
// replacement nobody finished. A laptop that last synced before a dropped
// delete starts again from 0.
func PurgeCloset( store *db.Store , now time.Time ) ( removed int , err error ) {
	err = store.Write( func( tx *db.Tx ) ( tx_err error ) {
		state , tx_err := closetState( tx )
		if errors.Is( tx_err , ErrClosetNotSetUp ) { return nil }
		if tx_err != nil { return }
		changed := false
		gone := []int64{}
		removed , tx_err = tx.DeleteWhere( db.BucketClosetTombs , func() any { return &ClosetDoc{} } , func( _ []byte , item any ) ( old bool ) {
			doc := item.( *ClosetDoc )
			if old = now.Sub( doc.UpdatedAt ) > ClosetTombstoneAge; old { gone = append( gone , doc.Seq ) }
			return
		} )
		if tx_err != nil { return }
		for _ , seq := range gone {
			if tx_err = tx.Delete( db.BucketClosetFeed , closetSeqKey( seq ) ); tx_err != nil { return }
			state.Horizon = max( state.Horizon , seq )
			changed = true
		}
		if state.Next != nil && now.Sub( state.Next.At ) > closetStagedAge {
			state.Next = nil
			if tx_err = tx.Clear( db.BucketClosetStaged ); tx_err != nil { return }
			changed = true
		}
		if changed { tx_err = tx.Put( db.BucketCloset , closetStateKey , state ) }
		return
	} )
	return
}

// FreshClosetFeed gives the closet a new feed id. A restored database needs
// it: its change numbers and versions went back, and will be handed out again
// for other writes, so every laptop has to start again from 0.
func FreshClosetFeed( store *db.Store ) ( err error ) {
	err = store.Write( func( tx *db.Tx ) ( tx_err error ) {
		state , tx_err := closetState( tx )
		if errors.Is( tx_err , ErrClosetNotSetUp ) { return nil }
		if tx_err != nil { return }
		state.Feed = encryption.GenerateURLToken( 16 )
		return tx.Put( db.BucketCloset , closetStateKey , state )
	} )
	return
}

// Replacing the closet key, for a lost laptop. A browser holding the old key
// seals every record again with a new one and sends them here, where they wait
// beside the live ones (StageCloset). Work goes on meanwhile. The last step
// (CommitClosetKeys) puts them all in place at once, and only if each was made
// from the record as it is now. From then on nothing sealed with the old key
// is here, or taken.

// StartClosetKeys begins a replacement, dropping any that was under way.
func StartClosetKeys( store *db.Store , locks map[string]string ) ( key_id string , err error ) {
	keys , err := newClosetKeys( locks )
	if err != nil { return }
	err = store.Write( func( tx *db.Tx ) ( tx_err error ) {
		state , tx_err := closetState( tx )
		if tx_err != nil { return }
		if keys.KeyID == state.KeyID { return ErrClosetBadLock }
		state.Next = &keys
		if tx_err = tx.Clear( db.BucketClosetStaged ); tx_err != nil { return }
		return tx.Put( db.BucketCloset , closetStateKey , state )
	} )
	key_id = keys.KeyID
	return
}

// closetReplacing is the state, when key_id is the replacement under way.
func closetReplacing( tx *db.Tx , key_id string ) ( state *ClosetState , err error ) {
	state , err = closetState( tx )
	if err == nil && ( state.Next == nil || state.Next.KeyID != key_id ) { err = ErrClosetNotReplacing }
	return
}

// StageCloset keeps records sealed with the new keys. Each op's IfVersion is
// the version of the live record it was made from.
func StageCloset( store *db.Store , key_id string , ops []ClosetOp ) ( err error ) {
	err = store.Write( func( tx *db.Tx ) ( tx_err error ) {
		state , tx_err := closetReplacing( tx , key_id )
		if tx_err != nil { return }
		for _ , op := range ops {
			if _ , tx_err = state.Next.holds( op.Collection , op.Body ); tx_err != nil { return }
			if tx_err = tx.Put( db.BucketClosetStaged , closetPlace( op.Collection , op.ID ) , &closetStaged{ Version: *op.IfVersion , Body: op.Body } ); tx_err != nil { return }
		}
		return
	} )
	return
}

// closetMissingMax is the most records CommitClosetKeys names at once.
const closetMissingMax = 100

// CommitClosetKeys finishes a replacement. missing is records that were not
// staged, or were written since: then nothing changed, and they are to be
// staged before trying again.
func CommitClosetKeys( store *db.Store , key_id string ) ( missing [][2]string , err error ) {
	err = store.Write( func( tx *db.Tx ) ( tx_err error ) {
		state , tx_err := closetReplacing( tx , key_id )
		if tx_err != nil { return }
		ready := []ClosetDoc{}
		for _ , collection := range ClosetCollections {
			tx_err = closetEach( tx , collection , func( key []byte , open func( any ) error ) ( bool , error ) {
				var doc ClosetDoc
				var staged closetStaged
				if open_err := open( &doc ); open_err != nil { return false , open_err }
				get_err := tx.Get( db.BucketClosetStaged , key , &staged )
				if get_err != nil && errors.Is( get_err , db.ErrNotFound ) == false { return false , get_err }
				if get_err != nil || staged.Version != doc.Version {
					missing = append( missing , [2]string{ doc.Collection , doc.ID } )
					return len( missing ) < closetMissingMax , nil
				}
				var size_err error
				doc.Body = staged.Body
				doc.Size , size_err = state.Next.holds( doc.Collection , doc.Body )
				ready = append( ready , doc )
				return true , size_err
			} )
			if tx_err != nil { return }
		}
		if len( missing ) > 0 { return }
		for index := range ready {
			if tx_err = tx.Put( db.BucketClosetDocs , closetPlace( ready[ index ].Collection , ready[ index ].ID ) , &ready[ index ] ); tx_err != nil { return }
		}
		state.ClosetKeys , state.Next = *state.Next , nil
		state.Feed = encryption.GenerateURLToken( 16 )
		if tx_err = tx.Clear( db.BucketClosetStaged ); tx_err != nil { return }
		return tx.Put( db.BucketCloset , closetStateKey , state )
	} )
	return
}
