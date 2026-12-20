package models

import (
	errors "errors"
	time "time"

	db "github.com/8529398670/MastersClosetTracker/server/db"
	encryption "github.com/8529398670/MastersClosetTracker/server/encryption"
)

// RemoteBackup is the owner's access key for the E2EEDB folder that keeps a
// second copy of the backups (server/backup/remote.go), and how the last copy
// went. There is one, in control.db.
type RemoteBackup struct {
	// Token is the access key, sealed on its own beyond the record's own
	// encryption. URL is the server it was given for: it is never sent to
	// another, whatever backups.remote_url says later.
	Token     string     `json:"token"`
	URL       string     `json:"url"`
	Folder    string     `json:"folder"`
	ExpiresAt *time.Time `json:"expires_at,omitempty"`
	SavedAt   time.Time  `json:"saved_at"`
	// LastAt is when the newest copy there was made, and Kept how many there
	// are.
	LastAt    *time.Time `json:"last_at,omitempty"`
	LastBytes int64      `json:"last_bytes,omitempty"`
	Kept      int        `json:"kept,omitempty"`
	// Asked is "Back up now": the next run does not wait until one is due.
	Asked bool `json:"asked,omitempty"`
}

var remoteBackupKey = []byte( "remote" )

// GetRemoteBackup is nil when no access key is saved.
func GetRemoteBackup( store *db.Store ) ( record *RemoteBackup , err error ) {
	record = &RemoteBackup{}
	err = store.Get( db.BucketRemoteBackup , remoteBackupKey , record )
	if err != nil { record = nil }
	if errors.Is( err , db.ErrNotFound ) { err = nil }
	return
}

// Open is the access key itself.
func ( record *RemoteBackup ) Open( store *db.Store ) ( token string , err error ) {
	return encryption.ChaChaDecryptBase64String( encryption.SubKey( store.Root() , encryption.PurposeRemoteBackup ) , record.Token )
}

// SaveRemoteBackup keeps record with token as its access key, replacing any
// there was.
func SaveRemoteBackup( store *db.Store , record *RemoteBackup , token string ) ( err error ) {
	if record.Token , err = encryption.ChaChaEncryptString( encryption.SubKey( store.Root() , encryption.PurposeRemoteBackup ) , token ); err != nil { return }
	record.SavedAt = time.Now().UTC()
	err = store.Put( db.BucketRemoteBackup , remoteBackupKey , record )
	return
}

// RemoteBackupMade notes a finished copy, unless the access key it was made
// with was replaced or removed meanwhile.
func RemoteBackupMade( store *db.Store , made *RemoteBackup ) ( err error ) {
	err = store.Write( func( tx *db.Tx ) ( tx_err error ) {
		current := &RemoteBackup{}
		tx_err = tx.Get( db.BucketRemoteBackup , remoteBackupKey , current )
		if errors.Is( tx_err , db.ErrNotFound ) { return nil }
		if tx_err != nil || current.Token != made.Token { return }
		return tx.Put( db.BucketRemoteBackup , remoteBackupKey , made )
	} )
	return
}

// AskForRemoteBackup has the next run make a copy. found is false when no
// access key is saved.
func AskForRemoteBackup( store *db.Store ) ( found bool , err error ) {
	err = store.UpdateValue( db.BucketRemoteBackup , remoteBackupKey , func() any { return &RemoteBackup{} } , func( item any ) error {
		item.( *RemoteBackup ).Asked = true
		return nil
	} )
	found = err == nil
	if errors.Is( err , db.ErrNotFound ) { err = nil }
	return
}

func DeleteRemoteBackup( store *db.Store ) ( err error ) {
	err = store.Delete( db.BucketRemoteBackup , remoteBackupKey )
	if errors.Is( err , db.ErrNotFound ) { err = nil }
	return
}
