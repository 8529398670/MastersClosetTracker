package main

import (
	bytes "bytes"
	context "context"
	xml "encoding/xml"
	fmt "fmt"
	log "log"
	os "os"
	exec "os/exec"
	filepath "path/filepath"
	strings "strings"
)

const agent = "org.masterscloset.client"

// Started again if it crashes, not if it was told to stop.
const agentFile = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key><string>%s</string>
	<key>ProgramArguments</key><array><string>%s</string><string>serve</string></array>
	<key>RunAtLoad</key><true/>
	<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
	<key>ProcessType</key><string>Interactive</string>
</dict>
</plist>
`

func agentPath() ( path string , err error ) {
	home , err := os.UserHomeDir()
	path = filepath.Join( home , "Library" , "LaunchAgents" , agent + ".plist" )
	return
}

func domain() ( name string ) {
	name = fmt.Sprintf( "gui/%d" , os.Getuid() )
	return
}

func startAtLogin( folder string ) ( err error ) {
	if err = notAtLogin(); err != nil { return }
	path , err := agentPath()
	if err != nil { return }
	if err = os.MkdirAll( filepath.Dir( path ) , 0o755 ); err != nil { return }
	var quoted bytes.Buffer
	if err = xml.EscapeText( &quoted , []byte( program( folder ) ) ); err != nil { return }
	if err = os.WriteFile( path , []byte( fmt.Sprintf( agentFile , agent , quoted.String() ) ) , 0o644 ); err != nil { return }
	_ , err = run( "launchctl" , "bootstrap" , domain() , path )
	return
}

func notAtLogin() ( err error ) {
	path , err := agentPath()
	if err != nil { return }
	if _ , missing := run( "launchctl" , "print" , domain() + "/" + agent ); missing == nil {
		// It may say it is still stopping, which is fine.
		if _ , err = run( "launchctl" , "bootout" , domain() + "/" + agent ); err != nil && strings.Contains( err.Error() , "in progress" ) { err = nil }
		if err != nil { return }
	}
	if err = os.Remove( path ); os.IsNotExist( err ) { err = nil }
	return
}

// run answers what the command printed, in the error when it fails.
func run( command string , arguments ...string ) ( output []byte , err error ) {
	ctx , cancel := context.WithTimeout( context.Background() , sendWait )
	defer cancel()
	running := exec.CommandContext( ctx , command , arguments... )
	output , err = running.CombinedOutput()
	output = bytes.TrimSpace( output )
	if ctx.Err() != nil { err = ctx.Err() }
	if err != nil { err = fmt.Errorf( "%w %s" , err , output ) }
	return
}

// The icon: Masters Closet in the user's Applications, which runs "open".
const launcherPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleName</key><string>Masters Closet</string>
	<key>CFBundleIdentifier</key><string>org.masterscloset.open</string>
	<key>CFBundleExecutable</key><string>open-closet</string>
	<key>CFBundlePackageType</key><string>APPL</string>
	<key>LSUIElement</key><true/>
</dict>
</plist>
`

func launcherPath() ( path string , err error ) {
	home , err := os.UserHomeDir()
	path = filepath.Join( home , "Applications" , "Masters Closet.app" )
	return
}

func makeLauncher( folder string ) ( err error ) {
	path , err := launcherPath()
	if err != nil { return }
	if err = os.RemoveAll( path ); err != nil { return }
	inside := filepath.Join( path , "Contents" , "MacOS" )
	if err = os.MkdirAll( inside , 0o755 ); err != nil { return }
	if err = os.WriteFile( filepath.Join( path , "Contents" , "Info.plist" ) , []byte( launcherPlist ) , 0o644 ); err != nil { return }
	script := "#!/bin/sh\nexec '" + strings.ReplaceAll( program( folder ) , "'" , `'\''` ) + "' open\n"
	err = os.WriteFile( filepath.Join( inside , "open-closet" ) , []byte( script ) , 0o755 )
	return
}

func removeLauncher() ( err error ) {
	path , err := launcherPath()
	if err != nil { return }
	err = os.RemoveAll( path )
	return
}

func openBrowser( address string ) ( err error ) {
	_ , err = run( "open" , address )
	return
}

// relaunch starts the newer copy: launchd starts it again when it ends with
// a failure (KeepAlive above).
func relaunch( folder string ) ( err error ) {
	log.Print( "starting the newer copy" )
	os.Exit( 75 )
	return
}
