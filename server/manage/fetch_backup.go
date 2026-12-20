package manage

import (
	context "context"
	flag "flag"
	fmt "fmt"
	io "io"
	os "os"
	time "time"

	backup "github.com/8529398670/MastersClosetTracker/server/backup"
)

// commandFetchBackup gets a backup out of E2EEDB (backup/remote.go). It is
// for a machine that has nothing yet, so it reads no config and opens no
// database.
func commandFetchBackup( arguments []string ) ( err error ) {
	set := flag.NewFlagSet( "fetch-backup" , flag.ExitOnError )
	url := set.String( "url" , "" , "the E2EEDB address, like https://docs.example.com" )
	token_file := set.String( "token-file" , "" , "a file with the folder's access key, or - for stdin" )
	out := set.String( "out" , "" , "the file to write, or - for stdout" )
	list := set.Bool( "list" , false , "only list the backups there" )
	id := set.String( "id" , "" , "which one, from -list (default: the newest)" )
	set.Parse( arguments )
	if *url == "" || *token_file == "" || ( *out == "" && *list == false ) {
		err = fmt.Errorf( "-url, -token-file and -out are required (or -list in place of -out)" )
		return
	}

	source := os.Stdin
	if *token_file != "-" {
		if source , err = os.Open( *token_file ); err != nil { return }
		defer source.Close()
	}
	token , err := io.ReadAll( io.LimitReader( source , 1 << 16 ) )
	if err != nil { return }
	remote , err := backup.OpenRemote( *url , string( token ) )
	if err != nil { return }
	ctx := context.Background()
	copies , err := remote.List( ctx )
	if err != nil { return }
	if *list {
		for _ , kept := range copies { fmt.Printf( "%s  %s  %d bytes  %s\n" , kept.ID , kept.CreatedAt.Format( time.RFC3339 ) , kept.File.Size , kept.App ) }
		return
	}
	for index := range copies {
		if *id != "" && copies[ index ].ID != *id { continue }
		err = writeFetched( ctx , remote , copies[ index ] , *out )
		return
	}
	err = fmt.Errorf( "there is no such backup in that folder" )
	return
}

// writeFetched has nothing at out until all of it has arrived and checked out.
func writeFetched( ctx context.Context , remote *backup.Remote , kept backup.RemoteCopy , out string ) ( err error ) {
	if out == "-" {
		err = remote.Get( ctx , kept , os.Stdout )
	} else {
		if _ , stat_err := os.Stat( out ); stat_err == nil { return fmt.Errorf( "%s already exists" , out ) }
		partial := out + ".partial"
		target , open_err := os.OpenFile( partial , os.O_WRONLY|os.O_CREATE|os.O_TRUNC , 0o600 )
		if open_err != nil { return open_err }
		defer os.Remove( partial )
		err = remote.Get( ctx , kept , target )
		if err == nil { err = target.Sync() }
		if close_err := target.Close(); err == nil { err = close_err }
		if err == nil { err = os.Rename( partial , out ) }
	}
	if err != nil { return }
	fmt.Fprintf( os.Stderr , "Fetched the backup from %s (%d bytes).\n" , kept.CreatedAt.Format( time.RFC3339 ) , kept.File.Size )
	fmt.Fprintln( os.Stderr , "It has that server's secret.key in it: restore it, then delete the file." )
	return
}
