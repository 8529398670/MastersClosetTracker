package main

import (
	errors "errors"
	fmt "fmt"
	log "log"
	os "os"
	exec "os/exec"
	filepath "path/filepath"
	strings "strings"
	syscall "syscall"
)

// systemd runs it as a service of the account, from when the computer starts,
// and starts it again whenever it ends. Where there is no systemd, the desktop
// starts what ~/.config/autostart lists at login. Desktops show what
// ~/.local/share/applications lists among the programs.

const unit = "masters-closet.service"

// serviceMark is set for the copy systemd runs.
const serviceMark = "MASTERS_CLOSET_SERVICE"

const unitFile = `[Unit]
Description=Masters Closet print helper
StartLimitIntervalSec=0

[Service]
ExecStart=%s serve
Environment=` + serviceMark + `=1
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
`

func unitText( folder string ) ( text string ) {
	// ExecStart's own quoting: % and $ are doubled.
	quoted := strings.NewReplacer( `\` , `\\` , `"` , `\"` , "%" , "%%" , "$" , "$$" ).Replace( program( folder ) )
	text = fmt.Sprintf( unitFile , `"` + quoted + `"` )
	return
}

func unitPath() ( path string , err error ) {
	path , err = homeFile( ".config" , "systemd" , "user" , unit )
	return
}

// hasSystemd says whether this account's systemd answers.
func hasSystemd() ( has bool ) {
	_ , err := run( "systemctl" , "--user" , "show-environment" )
	has = err == nil
	return
}

func startService( folder string ) ( err error ) {
	path , err := unitPath()
	if err != nil { return }
	if err = writeEntry( path , unitText( folder ) ); err != nil { return }
	for _ , each := range [][]string{ { "daemon-reload" } , { "enable" , unit } , { "restart" , unit } } {
		if _ , err = run( "systemctl" , append( []string{ "--user" } , each... )... ); err != nil { return }
	}
	// Without this it starts at sign-in, not with the computer.
	if _ , failed := run( "loginctl" , "--no-ask-password" , "enable-linger" ); failed != nil { log.Printf( "it will start at sign-in, not before: %v" , failed ) }
	return
}

// adopt hands a copy the desktop started, as older ones were installed, to
// systemd.
func adopt( folder string ) ( moved bool ) {
	if os.Getenv( serviceMark ) != "" || adoptable( folder ) == false || hasSystemd() == false { return }
	if err := startService( folder ); err != nil {
		log.Printf( "the service: %v" , err )
		_ = removeService()
		return
	}
	if err := removeAutostart(); err != nil { log.Printf( "autostart: %v" , err ) }
	moved = true
	return
}

func removeService() ( err error ) {
	path , err := unitPath()
	if err != nil { return }
	if _ , missing := os.Stat( path ); os.IsNotExist( missing ) { return }
	if _ , err = run( "systemctl" , "--user" , "disable" , "--now" , unit ); err != nil { return }
	if err = os.Remove( path ); err != nil { return }
	_ , err = run( "systemctl" , "--user" , "daemon-reload" )
	return
}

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
	if hasSystemd() {
		err = startService( folder )
		return
	}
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
	err = errors.Join( removeService() , removeAutostart() )
	return
}

func removeAutostart() ( err error ) {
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

// relaunch starts the newer copy: systemd does when this one ends. Without it,
// in a session of its own so that it outlives this one.
func relaunch( folder string ) ( err error ) {
	if os.Getenv( serviceMark ) != "" {
		log.Print( "starting the newer copy" )
		os.Exit( 75 )
	}
	started := exec.Command( program( folder ) , "serve" )
	started.Dir = folder
	started.SysProcAttr = &syscall.SysProcAttr{ Setsid: true }
	if err = started.Start(); err != nil { return }
	err = started.Process.Release()
	return
}
