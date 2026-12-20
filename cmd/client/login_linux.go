package main

import (
	fmt "fmt"
	os "os"
	exec "os/exec"
	filepath "path/filepath"
	strings "strings"
	syscall "syscall"
)

// Linux desktops start what ~/.config/autostart lists at login, and show what
// ~/.local/share/applications lists among the programs.

const entryFile = `[Desktop Entry]
Type=Application
Name=Masters Closet
Exec=%s %s
Terminal=false
Categories=Office;
`

func entry( folder string , command string ) ( text string ) {
	// The Exec key's own quoting: a path in double quotes, with \ " ` $
	// escaped.
	quoted := strings.NewReplacer( `\` , `\\` , `"` , `\"` , "`" , "\\`" , "$" , `\$` ).Replace( program( folder ) )
	text = fmt.Sprintf( entryFile , `"` + quoted + `"` , command )
	return
}

func homeFile( parts ...string ) ( path string , err error ) {
	home , err := os.UserHomeDir()
	path = filepath.Join( append( []string{ home } , parts... )... )
	return
}

func writeEntry( path string , text string ) ( err error ) {
	if err = os.MkdirAll( filepath.Dir( path ) , 0o755 ); err != nil { return }
	err = os.WriteFile( path , []byte( text ) , 0o644 )
	return
}

func startAtLogin( folder string ) ( err error ) {
	path , err := homeFile( ".config" , "autostart" , "masters-closet.desktop" )
	if err != nil { return }
	if err = writeEntry( path , entry( folder , "serve" ) + "X-GNOME-Autostart-enabled=true\n" ); err != nil { return }
	started := exec.Command( program( folder ) , "serve" )
	started.Dir = folder
	if err = started.Start(); err != nil { return }
	err = started.Process.Release()
	return
}

func notAtLogin() ( err error ) {
	path , err := homeFile( ".config" , "autostart" , "masters-closet.desktop" )
	if err != nil { return }
	if err = os.Remove( path ); os.IsNotExist( err ) { err = nil }
	return
}

func makeLauncher( folder string ) ( err error ) {
	path , err := homeFile( ".local" , "share" , "applications" , "masters-closet.desktop" )
	if err != nil { return }
	err = writeEntry( path , entry( folder , "open" ) )
	return
}

func removeLauncher() ( err error ) {
	path , err := homeFile( ".local" , "share" , "applications" , "masters-closet.desktop" )
	if err != nil { return }
	if err = os.Remove( path ); os.IsNotExist( err ) { err = nil }
	return
}

func openBrowser( address string ) ( err error ) {
	err = exec.Command( "xdg-open" , address ).Start()
	return
}

// relaunch starts the newer copy, in a session of its own so that it outlives
// this one.
func relaunch( folder string ) ( err error ) {
	started := exec.Command( program( folder ) , "serve" )
	started.Dir = folder
	started.SysProcAttr = &syscall.SysProcAttr{ Setsid: true }
	if err = started.Start(); err != nil { return }
	err = started.Process.Release()
	return
}
