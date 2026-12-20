package backup

import (
	context "context"
	json "encoding/json"
	errors "errors"
	fmt "fmt"
	io "io"
	os "os"
	filepath "path/filepath"
	sort "sort"
	strings "strings"
	time "time"

	client "github.com/8529398670/E2EEDB/client"

	config "github.com/8529398670/MastersClosetTracker/server/config"
	instances "github.com/8529398670/MastersClosetTracker/server/instances"
	models "github.com/8529398670/MastersClosetTracker/server/models"
)

// The second copy, somewhere else: a whole backup, with secret.key in it, kept
// in one E2EEDB folder (backups.remote_url). E2EEDB's client encrypts it here
// with the folder's access key before it is sent, so that server only holds
// ciphertext. With the access key and `manage fetch-backup`, the app can be
// rebuilt on a new machine after the old one is lost whole.
//
// In the folder each copy is an attachment (client.File) and one small
// document that names it. The document is written last and deleted first, so
// whatever is named is whole. Nothing else may be in the folder.

const (
	remotePrefix = "backup_"
	remoteCheck  = "check_"
	// remoteKeepNewest copies are always kept, and the newest one of each of
	// the last remoteKeepDays days.
	remoteKeepNewest = 3
	remoteKeepDays   = 7
	// remoteTimeout ends a copy that is getting nowhere. The next run starts
	// over.
	remoteTimeout = 50 * time.Minute
	remoteFolderPattern = ".backup-remote-*"
)

var (
	ErrRemoteToken    = errors.New( "remote_token_invalid" )
	ErrRemoteReadOnly = errors.New( "remote_read_only" )
	ErrRemoteInUse    = errors.New( "remote_folder_in_use" )
	// ErrRemoteMoved: backups.remote_url is not the address the access key
	// was saved for.
	ErrRemoteMoved = errors.New( "backups.remote_url changed since the access key was saved: save the key again on the Jobs screen" )
)

// RemoteCopy is one backup in the folder.
type RemoteCopy struct {
	ID        string      `json:"-"`
	File      client.File `json:"file"`
	CreatedAt time.Time   `json:"created_at"`
	App       string      `json:"app"`
}

// Remote is the folder copies are kept in.
type Remote struct {
	client *client.Client
	folder string
}

// OpenRemote makes no request. token is an E2EEDB access key for one folder.
func OpenRemote( url string , token string ) ( remote *Remote , err error ) {
	reached , err := client.NewScoped( url , strings.TrimSpace( token ) )
	if err != nil {
		err = fmt.Errorf( "%w: %w" , ErrRemoteToken , err )
		return
	}
	remote = &Remote{ client: reached , folder: reached.Scope().Collection() }
	return
}

// Check is whether copies can be kept there: the key writes, what it writes
// reads back, and the folder holds nothing but backups.
func ( remote *Remote ) Check( ctx context.Context ) ( record *models.RemoteBackup , err error ) {
	access , err := remote.client.Access( ctx )
	if err != nil { return }
	if access.Write == false || remote.client.Scope().CanWrite() == false {
		err = ErrRemoteReadOnly
		return
	}
	held , err := remote.list( ctx )
	if err != nil { return }
	if held.strangers > 0 {
		err = ErrRemoteInUse
		return
	}
	id , wrote , read := remoteCheck + client.NewID() , client.NewID() , ""
	if _ , err = remote.client.Set( ctx , remote.folder , id , wrote ); err != nil { return }
	_ , err = remote.client.Get( ctx , remote.folder , id , &read )
	if _ , delete_err := remote.client.Delete( ctx , remote.folder , id ); err == nil { err = delete_err }
	if err == nil && read != wrote { err = errors.New( "what was written did not read back" ) }
	if err != nil { return }
	record = &models.RemoteBackup{ Folder: remote.folder , ExpiresAt: access.ExpiresAt , Kept: len( held.copies ) }
	if len( held.copies ) > 0 { record.LastAt , record.LastBytes = &held.copies[ 0 ].CreatedAt , held.copies[ 0 ].File.Size }
	return
}

// remoteHeld is what the folder holds: the copies, newest first, the pieces of
// files by the file's id with when each was last added to, and how many
// documents are none of ours.
type remoteHeld struct {
	copies    []RemoteCopy
	checks    []client.Meta
	pieces    map[string][]client.Meta
	strangers int
}

func ( remote *Remote ) list( ctx context.Context ) ( held remoteHeld , err error ) {
	held.pieces = map[string][]client.Meta{}
	refs := []client.Ref{}
	for offset := 0; offset >= 0; {
		var page []client.Meta
		if page , offset , err = remote.client.List( ctx , remote.folder , offset , 500 ); err != nil { return }
		for _ , meta := range page {
			file , is_piece := strings.CutPrefix( meta.ID , "_file_" )
			switch {
			case is_piece:
				file = file[ : max( 0 , strings.LastIndex( file , "_" ) ) ]
				held.pieces[ file ] = append( held.pieces[ file ] , meta )
			case strings.HasPrefix( meta.ID , remotePrefix ):
				refs = append( refs , client.Ref{ Collection: remote.folder , ID: meta.ID } )
			case strings.HasPrefix( meta.ID , remoteCheck ):
				held.checks = append( held.checks , meta )
			default:
				held.strangers++
			}
		}
	}
	found , err := remote.client.GetMany( ctx , refs )
	if err != nil { return }
	for _ , row := range found {
		// Deleted since it was listed.
		if errors.Is( row.Err , client.ErrNotFound ) { continue }
		if row.Err != nil { return held , row.Err }
		kept := RemoteCopy{ ID: row.ID }
		if err = json.Unmarshal( row.Data , &kept ); err != nil { return }
		held.copies = append( held.copies , kept )
	}
	sort.Slice( held.copies , func( a int , b int ) bool { return held.copies[ a ].CreatedAt.After( held.copies[ b ].CreatedAt ) } )
	return
}

// List is every copy there, newest first.
func ( remote *Remote ) List( ctx context.Context ) ( copies []RemoteCopy , err error ) {
	held , err := remote.list( ctx )
	copies = held.copies
	return
}

// Put sends the backup at path. Its document is written once all of it is
// there.
func ( remote *Remote ) Put( ctx context.Context , made Result ) ( err error ) {
	handle , err := os.Open( made.Path )
	if err != nil { return }
	defer handle.Close()
	file , err := remote.client.PutFile( ctx , remote.folder , filepath.Base( made.Path ) , "application/gzip" , handle )
	if err != nil { return }
	kept := RemoteCopy{ File: file , CreatedAt: made.Manifest.CreatedAt , App: made.Manifest.App }
	if _ , err = remote.client.Set( ctx , remote.folder , remotePrefix + client.NewID() , kept ); err != nil {
		remote.client.DeleteFile( context.WithoutCancel( ctx ) , file )
	}
	return
}

// Get writes a copy to out. What out got is only good when err is nil: the
// last check covers the whole file.
func ( remote *Remote ) Get( ctx context.Context , kept RemoteCopy , out io.Writer ) ( err error ) {
	err = remote.client.GetFile( ctx , kept.File , out )
	return
}

// remoteSurplus is which copies, given newest first, can go: all but the
// newest few and the newest of each recent day. When room (bytes) is above 0
// the days kept also have to fit in it, so the next copy does too.
func remoteSurplus( copies []RemoteCopy , at time.Time , room int64 ) ( surplus []RemoteCopy ) {
	days := map[string]bool{}
	used := int64( 0 )
	for index , kept := range copies {
		day := kept.CreatedAt.UTC().Format( time.DateOnly )
		wanted := index < remoteKeepNewest || ( days[ day ] == false && at.Sub( kept.CreatedAt ) < remoteKeepDays * 24 * time.Hour )
		if index > 0 && room > 0 && used + kept.File.Size > room { wanted = false }
		if wanted == false {
			surplus = append( surplus , kept )
			continue
		}
		days[ day ] = true
		used += kept.File.Size
	}
	return
}

// prune deletes the surplus, and pieces no document names: a copy that was cut
// off. Those wait a day, in case it is still being sent.
func ( remote *Remote ) prune( ctx context.Context ) ( left []RemoteCopy , removed int , err error ) {
	held , err := remote.list( ctx )
	if err != nil { return }
	access , err := remote.client.Access( ctx )
	if err != nil { return }
	room := int64( 0 )
	if access.QuotaBytes > 0 && len( held.copies ) > 0 {
		ours := int64( 0 )
		for _ , kept := range held.copies { ours += kept.File.Size }
		// What others use of the quota, and the next copy with some growth.
		room = max( 1 , access.QuotaBytes - max( 0 , access.UsedBytes - ours ) - held.copies[ 0 ].File.Size * 5 / 4 )
	}
	named := map[string]bool{}
	gone := map[string]bool{}
	for _ , kept := range held.copies { named[ kept.File.ID ] = true }
	for _ , kept := range remoteSurplus( held.copies , now() , room ) {
		if _ , err = remote.client.Delete( ctx , remote.folder , kept.ID ); err != nil && errors.Is( err , client.ErrNotFound ) == false { return }
		// The file is looked for in this folder only, whatever kept says.
		kept.File.Collection = remote.folder
		if err = remote.client.DeleteFile( ctx , kept.File ); err != nil { return }
		gone[ kept.ID ] = true
		removed++
	}
	for _ , kept := range held.copies {
		if gone[ kept.ID ] == false { left = append( left , kept ) }
	}
	if held.strangers > 0 { return }
	stale := held.checks
	for file , pieces := range held.pieces {
		if named[ file ] == false { stale = append( stale , pieces... ) }
	}
	for _ , meta := range stale {
		if now().Sub( meta.UpdatedAt ) < staleAfter { continue }
		if _ , err = remote.client.Delete( ctx , remote.folder , meta.ID ); err != nil && errors.Is( err , client.ErrNotFound ) == false { return }
		err = nil
	}
	return
}

// RemoteState is whether copies are being made, and why not.
type RemoteState string

const (
	RemoteOff    RemoteState = "off"
	RemoteNoKey  RemoteState = "no access key"
	RemoteNotDue RemoteState = "not due"
	RemoteMade   RemoteState = "made"
)

// RunRemote makes a backup and sends it, if one is due, then deletes the old
// copies there. Nothing there is deleted before a new one has arrived.
func RunRemote( manager *instances.Manager , cfg *config.Config ) ( state RemoteState , made Result , removed int , err error ) {
	if state = RemoteOff; cfg.Backups.RemoteURL == "" { return }
	store := manager.Control()
	record , err := models.GetRemoteBackup( store )
	if err != nil { return }
	if state = RemoteNoKey; record == nil { return }
	if record.URL != cfg.Backups.RemoteURL {
		err = ErrRemoteMoved
		return
	}
	if state = RemoteNotDue; record.Asked == false && record.LastAt != nil && now().Sub( *record.LastAt ) < cfg.Backups.RemoteInterval - dueSlack { return }
	token , err := record.Open( store )
	if err != nil { return }
	remote , err := OpenRemote( record.URL , token )
	if err != nil { return }

	// The file has secret.key in it, so it goes as soon as it is sent, and
	// one a crash left behind goes now.
	if err = os.MkdirAll( cfg.Backups.Dir , 0o700 ); err != nil { return }
	left_behind , _ := filepath.Glob( filepath.Join( cfg.Backups.Dir , remoteFolderPattern ) )
	for _ , folder := range left_behind { os.RemoveAll( folder ) }
	folder , err := os.MkdirTemp( cfg.Backups.Dir , remoteFolderPattern )
	if err != nil { return }
	defer os.RemoveAll( folder )
	if made , err = Create( manager , cfg , Options{ Out: folder , IncludeKey: true , Auto: true } ); err != nil { return }

	ctx , cancel := context.WithTimeout( context.Background() , remoteTimeout )
	defer cancel()
	if err = remote.Put( ctx , made ); err != nil { return }
	state = RemoteMade
	record.LastAt , record.LastBytes , record.Asked = &made.Manifest.CreatedAt , made.Bytes , false
	copies , removed , prune_err := remote.prune( ctx )
	if prune_err == nil { record.Kept = len( copies ) }
	if access , access_err := remote.client.Access( ctx ); access_err == nil { record.ExpiresAt = access.ExpiresAt }
	err = models.RemoteBackupMade( store , record )
	if prune_err != nil { err = errors.Join( err , fmt.Errorf( "the copy was made, but old ones were not removed: %w" , prune_err ) ) }
	return
}
