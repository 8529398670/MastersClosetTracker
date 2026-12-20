// Package clientstamp writes what a laptop client needs to set itself up into
// the end of its program, and reads it back. The server stamps each copy as it
// is fetched (server/routes/client.go); the program reads its own file when it
// installs (cmd/client/install.go) and copies itself without it.
//
// The end of a stamped program is: the program, the stamp as JSON, its length
// as 4 bytes little-endian, then Magic. Windows, macOS and Linux all run a
// program with bytes after its end, and a Mac's signature does not cover them.
package clientstamp

import (
	binary "encoding/binary"
	json "encoding/json"
	errors "errors"
	bytes "bytes"
)

// Magic ends every stamped program.
const Magic = "MCLOSET1"

// maxStamp is more than any stamp.
const maxStamp = 16 << 10

// Stamp is what a copy carries.
type Stamp struct {
	// Closet is the closet's server, as an origin.
	Closet string `json:"closet"`
	// Enroll is the token that signs the laptop in, with the PIN.
	Enroll string `json:"enroll"`
}

// Write answers program with stamp at its end.
func Write( program []byte , stamp Stamp ) ( stamped []byte , err error ) {
	if _ , found := Read( program ); found {
		err = errors.New( "the program is already stamped" )
		return
	}
	payload , err := json.Marshal( stamp )
	if err != nil { return }
	stamped = make( []byte , 0 , len( program ) + len( payload ) + 4 + len( Magic ) )
	stamped = append( stamped , program... )
	stamped = append( stamped , payload... )
	stamped = binary.LittleEndian.AppendUint32( stamped , uint32( len( payload ) ) )
	stamped = append( stamped , Magic... )
	return
}

// Read answers the stamp at the end of file and the program before it.
// found is false, and program the whole file, when there is none.
func Read( file []byte ) ( stamp Stamp , found bool ) {
	_ , stamp , found = Split( file )
	return
}

// Split is Read, with the program as it was before it was stamped.
func Split( file []byte ) ( program []byte , stamp Stamp , found bool ) {
	program = file
	tail := len( Magic ) + 4
	if len( file ) < tail || bytes.Equal( file[ len( file ) - len( Magic ): ] , []byte( Magic ) ) == false { return }
	size := int( binary.LittleEndian.Uint32( file[ len( file ) - tail: ] ) )
	if size <= 0 || size > maxStamp || size > len( file ) - tail { return }
	start := len( file ) - tail - size
	if json.Unmarshal( file[ start : len( file ) - tail ] , &stamp ) != nil { return }
	program , found = file[ :start ] , true
	return
}
