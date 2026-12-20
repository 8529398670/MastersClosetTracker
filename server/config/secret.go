package config

// The secret key, in its own file.
//
// It is apart from config.yaml so that that can be edited while the server runs -- by the owner's
// Settings screen, by hand, by `config set` -- and mounted writable into the
// container, without any of that ever being able to read or replace the key.
// secret.key is written once and then only read, until a rotation replaces it.
//
// It sits beside config.yaml, wherever that is:
//
//	./config/secret.key                  a source checkout
//	~/.config/<slug>/secret.key          a portable binary
//	/app/config/secret.key               the container, mounted read-only

import (
	errors "errors"
	fmt "fmt"
	fs "io/fs"
	os "os"
	filepath "path/filepath"
	runtime "runtime"
	strings "strings"
	time "time"

	encryption "github.com/8529398670/MastersClosetTracker/server/encryption"
)

// SecretPathFor is the secret.key that goes with a config.yaml: the one in
// the same folder. One rule for a checkout, a portable install and the
// container means there is nothing else to configure, and nothing to get
// wrong when moving a deployment.
func SecretPathFor( config_path string ) ( path string ) {
	path = filepath.Join( filepath.Dir( config_path ) , SecretFileName )
	return
}

// GenerateSecret is a fresh key: 32 random bytes as 64 hex characters.
func GenerateSecret() ( key string ) {
	key = encryption.GenerateKeyHex()
	return
}

// ReadSecret reads and checks secret.key.
func ReadSecret( path string ) ( key string , err error ) {
	raw , err := os.ReadFile( path )
	if err != nil { return }
	key = strings.TrimSpace( string( raw ) )
	err = CheckSecretKey( key , path )
	return
}

// WriteSecret creates secret.key, refusing to overwrite one: an existing key
// is what existing data was written with. The key is read back before this
// returns, so a full disk or a lying filesystem is found now rather than the
// next time the server needs the key.
func WriteSecret( path string , key string ) ( err error ) {
	if err = CheckSecretKey( key , "the new secret key" ); err != nil { return }
	if err = os.MkdirAll( filepath.Dir( path ) , 0o700 ); err != nil {
		err = fmt.Errorf( "could not create %s: %w" , filepath.Dir( path ) , err )
		return
	}
	handle , err := os.OpenFile( path , os.O_WRONLY|os.O_CREATE|os.O_EXCL , 0o600 )
	if err != nil {
		err = fmt.Errorf( "could not create %s: %w" , path , err )
		return
	}
	_ , err = handle.WriteString( key + "\n" )
	if err == nil {
		err = handle.Sync()
	}
	if close_err := handle.Close(); err == nil {
		err = close_err
	}
	if err != nil {
		os.Remove( path )
		err = fmt.Errorf( "could not write %s: %w" , path , err )
		return
	}
	syncDir( filepath.Dir( path ) )
	written , err := ReadSecret( path )
	if err == nil && written != key {
		err = fmt.Errorf( "%s does not read back as the key just written to it" , path )
	}
	return
}

// ---------------------------------------------------------------------------
// key rotation
// ---------------------------------------------------------------------------

// A rotation (see server/rotate) changes two things that cannot change at the
// same instant: the data, and secret.key. So it stages everything first, and
// then writes one marker file. Before the marker, nothing has happened: the
// data and the key still match, and the staging folder can be thrown away.
// After it, the rotation is decided, and everything left is a rename that can
// be repeated: anything that finds the marker finishes the job forward.
//
// That is why this part lives here. The next thing to run after a crash has to
// finish before it reads the key, and Load is what reads the key.
const (
	// RotationDirName is the staging folder, inside the app directory so the
	// renames out of it stay on one filesystem.
	RotationDirName = ".rotate"
	rotationMarker  = "pending"

	// SecretNextSuffix and secretRetiredSuffix are beside secret.key.
	SecretNextSuffix    = ".next"
	secretRetiredSuffix = ".retired-"
)

// RotationDir is the staging folder.
func RotationDir( app_dir string ) ( path string ) {
	path = filepath.Join( app_dir , RotationDirName )
	return
}

// RotationPending reports a rotation that has been decided but not finished.
func RotationPending( app_dir string ) ( result bool ) {
	result = isFile( filepath.Join( RotationDir( app_dir ) , rotationMarker ) )
	return
}

// MarkRotation is the point of no return. Everything staged must already be
// on disk, which is why the folder is synced before and after.
func MarkRotation( app_dir string ) ( err error ) {
	directory := RotationDir( app_dir )
	syncDir( directory )
	handle , err := os.OpenFile( filepath.Join( directory , rotationMarker ) , os.O_WRONLY|os.O_CREATE|os.O_EXCL , 0o600 )
	if err != nil { return }
	err = handle.Sync()
	if close_err := handle.Close(); err == nil {
		err = close_err
	}
	if err == nil {
		syncDir( directory )
	}
	return
}

// FinishRotationData moves the staged database and log files into place. A
// file already moved is simply not there to move, so this can be repeated.
// RotationDatabases is the folder, inside the rotation folder, that holds the
// re-encrypted databases at their paths relative to the app dir.
const RotationDatabases = "databases"

func FinishRotationData( app_dir string , logs_dir string ) ( err error ) {
	directory := RotationDir( app_dir )
	// Each staged database is at its path relative to the app dir:
	// control.db or instances/<iid>/app.db.
	databases := filepath.Join( directory , RotationDatabases )
	err = filepath.WalkDir( databases , func( name string , entry fs.DirEntry , walk_err error ) ( visit_err error ) {
		if walk_err != nil {
			if errors.Is( walk_err , fs.ErrNotExist ) { return }
			visit_err = walk_err
			return
		}
		if entry.Type().IsRegular() == false { return }
		relative , visit_err := filepath.Rel( databases , name )
		if visit_err != nil { return }
		live := filepath.Join( app_dir , relative )
		if visit_err = os.Rename( name , live ); visit_err != nil { return }
		syncDir( filepath.Dir( live ) )
		return
	} )
	if err != nil { return }
	staged_logs := filepath.Join( directory , LogsDirName )
	entries , read_err := os.ReadDir( staged_logs )
	if read_err != nil { return }
	for _ , entry := range entries {
		if err = os.Rename( filepath.Join( staged_logs , entry.Name() ) , filepath.Join( logs_dir , entry.Name() ) ); err != nil { return }
	}
	syncDir( logs_dir )
	return
}

// FinishRotationKey retires secret.key and puts the new key in its place. The
// old key is kept because every backup made before now still needs it. retired
// is empty when there was nothing left to do.
func FinishRotationKey( secret_path string ) ( retired string , err error ) {
	next := secret_path + SecretNextSuffix
	if isFile( next ) == false { return }
	new_key , err := ReadSecret( next )
	if err != nil { return }
	old_key , err := ReadSecret( secret_path )
	if err != nil { return }
	if old_key != new_key {
		retired = secret_path + secretRetiredSuffix + time.Now().UTC().Format( "20060102-150405" )
		// Already there means a run cut short in this same second wrote it.
		if err = WriteSecret( retired , old_key ); err != nil && errors.Is( err , os.ErrExist ) == false { return }
	}
	if err = os.Rename( next , secret_path ); err != nil { return }
	syncDir( filepath.Dir( secret_path ) )
	return
}

// ClearRotation ends it. The marker goes first: a folder left without one is
// only something to clear away, which the next rotation does.
func ClearRotation( app_dir string ) ( err error ) {
	directory := RotationDir( app_dir )
	if err = os.Remove( filepath.Join( directory , rotationMarker ) ); err != nil && errors.Is( err , os.ErrNotExist ) == false { return }
	syncDir( directory )
	err = os.RemoveAll( directory )
	return
}

// finishRotation is what Load does on finding the marker.
func finishRotation( paths Paths , config_path string ) ( err error ) {
	if err = FinishRotationData( paths.AppDir , filepath.Join( paths.AppDir , LogsDirName ) ); err != nil { return }
	if _ , err = FinishRotationKey( SecretPathFor( config_path ) ); err != nil { return }
	err = ClearRotation( paths.AppDir )
	return
}

// secretState is what resolveSecret settled on.
type secretState struct {
	Key     string
	Created bool
}

// resolveSecret finds the key for the server to run on.
//
//   - secret.key exists: that is the key.
//   - it does not: a fresh install gets a new key. One with data (control.db
//     or instances/) does not -- a new key cannot read it, so the old one has
//     to come back.
//
// Inside the container nothing is written: config/ belongs to the host, and
// docker/run.sh makes the key there before it starts anything.
func resolveSecret( config_path string , app_dir string ) ( state secretState , err error ) {
	secret_path := SecretPathFor( config_path )
	if isFile( secret_path ) {
		state.Key , err = ReadSecret( secret_path )
		return
	}
	if InContainer() {
		err = fmt.Errorf( "no secret key at %s -- docker/run.sh mounts the project's config/secret.key there" , secret_path )
		return
	}
	if found , has_data := hasData( app_dir ); has_data {
		err = fmt.Errorf(
			"no secret key at %s, and %s exists.\n"+
				"  Restore secret.key from your backup -- a new key cannot read existing data." , secret_path , found )
		return
	}
	state.Key = GenerateSecret()
	if err = WriteSecret( secret_path , state.Key ); err != nil { return }
	state.Created = true
	return
}

// decodeOverDefaults is Parse without Validate: the file's values over the
// defaults, strictly decoded. Changing one setting must not depend on every
// other one being right.
func decodeOverDefaults( raw []byte , label string ) ( file *File , err error ) {
	file , err = Defaults()
	if err != nil { return }
	if err = decodeStrict( raw , file ); err != nil {
		err = fmt.Errorf( "%s: %w" , label , err )
	}
	return
}

// syncDir makes a rename or a new file in dir durable. Windows has no way to
// open a directory for this, and does not need it.
func syncDir( dir string ) {
	if runtime.GOOS == "windows" { return }
	if handle , err := os.Open( dir ); err == nil {
		handle.Sync()
		handle.Close()
	}
}
