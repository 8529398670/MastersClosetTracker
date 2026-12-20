package main

import (
	errors "errors"
	os "os"
	exec "os/exec"
	filepath "path/filepath"
	strings "strings"
	syscall "syscall"

	registry "golang.org/x/sys/windows/registry"
)

const (
	runKey  = `Software\Microsoft\Windows\CurrentVersion\Run`
	runName = "MastersCloset"
)

func startAtLogin( folder string ) ( err error ) {
	key , _ , err := registry.CreateKey( registry.CURRENT_USER , runKey , registry.SET_VALUE )
	if err != nil { return }
	defer key.Close()
	if err = key.SetStringValue( runName , `"` + program( folder ) + `" serve` ); err != nil { return }
	started := exec.Command( program( folder ) , "serve" )
	started.Dir = folder
	if err = started.Start(); err != nil { return }
	err = started.Process.Release()
	return
}

func notAtLogin() ( err error ) {
	key , err := registry.OpenKey( registry.CURRENT_USER , runKey , registry.SET_VALUE )
	if err != nil { return }
	defer key.Close()
	if err = key.DeleteValue( runName ); errors.Is( err , registry.ErrNotExist ) { err = nil }
	return
}

// The icon: Masters Closet in the Start menu and on the desktop, which runs
// "open". A shortcut is made through Windows' own scripting object.
func shortcuts() ( paths []string , err error ) {
	programs := filepath.Join( os.Getenv( "APPDATA" ) , "Microsoft" , "Windows" , "Start Menu" , "Programs" , "Masters Closet.lnk" )
	home , err := os.UserHomeDir()
	if err != nil { return }
	paths = []string{ programs , filepath.Join( home , "Desktop" , "Masters Closet.lnk" ) }
	return
}

func quotePS( text string ) ( quoted string ) {
	quoted = "'" + strings.ReplaceAll( text , "'" , "''" ) + "'"
	return
}

func makeLauncher( folder string ) ( err error ) {
	paths , err := shortcuts()
	if err != nil { return }
	script := "$shell = New-Object -ComObject WScript.Shell; "
	for _ , path := range paths {
		script += "$link = $shell.CreateShortcut(" + quotePS( path ) + "); $link.TargetPath = " + quotePS( program( folder ) ) + "; $link.Arguments = 'open'; $link.WorkingDirectory = " + quotePS( folder ) + "; $link.Save(); "
	}
	command := exec.Command( "powershell" , "-NoProfile" , "-NonInteractive" , "-Command" , script )
	command.SysProcAttr = &syscall.SysProcAttr{ HideWindow: true }
	err = command.Run()
	return
}

func removeLauncher() ( err error ) {
	paths , err := shortcuts()
	if err != nil { return }
	for _ , path := range paths {
		if gone := os.Remove( path ); gone != nil && os.IsNotExist( gone ) == false { err = errors.Join( err , gone ) }
	}
	return
}

func openBrowser( address string ) ( err error ) {
	err = exec.Command( "rundll32" , "url.dll,FileProtocolHandler" , address ).Start()
	return
}

// relaunch starts the newer copy.
func relaunch( folder string ) ( err error ) {
	started := exec.Command( program( folder ) , "serve" )
	started.Dir = folder
	if err = started.Start(); err != nil { return }
	err = started.Process.Release()
	return
}
