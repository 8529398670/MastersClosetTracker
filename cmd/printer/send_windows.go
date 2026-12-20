package main

import (
	errors "errors"
	os "os"
	exec "os/exec"
	filepath "path/filepath"
	syscall "syscall"

	registry "golang.org/x/sys/windows/registry"
)

// sumatra prints the PDF. It is beside this program, and found by its whole
// path: a bare name would also be looked for in other folders.
const sumatra = "SumatraPDF.exe"

func hideWindow( command *exec.Cmd ) { command.SysProcAttr = &syscall.SysProcAttr{ HideWindow: true } }

// printers are the names of this account's printers, as Windows lists them for
// older programs.
func printers() ( names []string , err error ) {
	key , err := registry.OpenKey( registry.CURRENT_USER , `Software\Microsoft\Windows NT\CurrentVersion\Devices` , registry.QUERY_VALUE )
	if errors.Is( err , registry.ErrNotExist ) {
		err = nil
		return
	}
	if err != nil { return }
	defer key.Close()
	names , err = key.ReadValueNames( -1 )
	return
}

// loaded: Windows does not know what is in a printer. SumatraPDF prints on the
// paper set in the printer's preferences, and shrinks a ticket too large for it.
func loaded( string ) ( ready []paper ) { return }

// The speed is the printer's own setting on Windows.
func send( printer string , _ int , _ paper , content []byte ) ( err error ) {
	self , err := os.Executable()
	if err != nil { return }
	program := filepath.Join( filepath.Dir( self ) , sumatra )
	if _ , err = os.Stat( program ); err != nil { return }
	err = asFile( content , func( path string ) ( err error ) {
		_ , err = run( program , "-print-to" , printer , "-silent" , path )
		return
	} )
	return
}
