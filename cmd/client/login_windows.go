package main

import (
	bytes "bytes"
	binary "encoding/binary"
	xml "encoding/xml"
	errors "errors"
	fmt "fmt"
	log "log"
	os "os"
	exec "os/exec"
	filepath "path/filepath"
	strings "strings"
	syscall "syscall"
	utf16 "unicode/utf16"

	windows "golang.org/x/sys/windows"
	registry "golang.org/x/sys/windows/registry"
)

const (
	runKey  = `Software\Microsoft\Windows\CurrentVersion\Run`
	runName = "MastersCloset"
)

// taskFile is a scheduled task of the account's own, which needs no
// administrator: every minute it starts the helper unless one is running. It
// runs in the account, not as a system service, because printers and their
// preferences belong to the account. Without these settings Windows would not
// start it on battery, and would end it after three days.
const taskFile = `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Keeps the Masters Closet print helper running.</Description></RegistrationInfo>
  <Triggers>
    <TimeTrigger>
      <Repetition><Interval>PT1M</Interval><StopAtDurationEnd>false</StopAtDurationEnd></Repetition>
      <StartBoundary>2020-01-01T00:00:00</StartBoundary>
      <Enabled>true</Enabled>
    </TimeTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author"><UserId>%s</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>5</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec><Command>%s</Command><Arguments>keep</Arguments></Exec>
  </Actions>
</Task>
`

// taskText is the task for the account with this id, as Windows reads it:
// UTF-16 with its mark.
func taskText( folder string , account string ) ( content []byte , err error ) {
	var path bytes.Buffer
	if err = xml.EscapeText( &path , []byte( program( folder ) ) ); err != nil { return }
	content = []byte{ 0xff , 0xfe }
	for _ , unit := range utf16.Encode( []rune( fmt.Sprintf( taskFile , account , path.String() ) ) ) { content = binary.LittleEndian.AppendUint16( content , unit ) }
	return
}

// accountID is the signed-in account's SID.
func accountID() ( id string , err error ) {
	user , err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil { return }
	id = user.User.Sid.String()
	return
}

// Each account of the computer has its own task.
func taskName( account string ) ( name string ) {
	name = runName + "-" + account
	return
}

func schtasks( arguments ...string ) ( err error ) {
	command := exec.Command( filepath.Join( os.Getenv( "SystemRoot" ) , "System32" , "schtasks.exe" ) , arguments... )
	command.SysProcAttr = &syscall.SysProcAttr{ HideWindow: true }
	output , err := command.CombinedOutput()
	if err != nil { err = fmt.Errorf( "schtasks: %w %s" , err , bytes.TrimSpace( output ) ) }
	return
}

func keepRunning( folder string ) ( err error ) {
	account , err := accountID()
	if err != nil { return }
	content , err := taskText( folder , account )
	if err != nil { return }
	path := filepath.Join( folder , "task.xml" )
	if err = os.WriteFile( path , content , 0o600 ); err != nil { return }
	defer os.Remove( path )
	err = schtasks( "/Create" , "/TN" , taskName( account ) , "/XML" , path , "/F" )
	return
}

func notKeptRunning() ( err error ) {
	account , err := accountID()
	if err != nil { return }
	if missing := schtasks( "/Query" , "/TN" , taskName( account ) ); missing != nil { return }
	err = schtasks( "/Delete" , "/TN" , taskName( account ) , "/F" )
	return
}

// adopt gives a copy installed before there was a task its task, and leaves it
// running.
func adopt( folder string ) ( moved bool ) {
	if adoptable( folder ) == false { return }
	if err := keepRunning( folder ); err != nil { log.Printf( "the task: %v" , err ) }
	return
}

// startAtLogin starts it now and at sign-in, and has Windows keep it running.
func startAtLogin( folder string ) ( err error ) {
	key , _ , err := registry.CreateKey( registry.CURRENT_USER , runKey , registry.SET_VALUE )
	if err != nil { return }
	defer key.Close()
	if err = key.SetStringValue( runName , `"` + program( folder ) + `" serve` ); err != nil { return }
	// Where an administrator forbids tasks, it still starts at sign-in.
	if failed := keepRunning( folder ); failed != nil { log.Printf( "the task: %v" , failed ) }
	err = background( folder )
	return
}

func notAtLogin() ( err error ) {
	if err = notKeptRunning(); err != nil { return }
	key , err := registry.OpenKey( registry.CURRENT_USER , runKey , registry.SET_VALUE )
	if errors.Is( err , registry.ErrNotExist ) { return nil }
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

// background starts the helper on its own, without the terminal or program
// that started it: closing that leaves it running, and the install's command
// does not wait for it.
func background( folder string ) ( err error ) {
	started := exec.Command( program( folder ) , "serve" )
	started.Dir = folder
	started.SysProcAttr = &syscall.SysProcAttr{ HideWindow: true , CreationFlags: detachedProcess | createNewProcessGroup | createBreakawayFromJob }
	if err = started.Start(); err != nil {
		// A job that may not be left: started within it.
		started = exec.Command( program( folder ) , "serve" )
		started.Dir = folder
		started.SysProcAttr = &syscall.SysProcAttr{ HideWindow: true , CreationFlags: detachedProcess | createNewProcessGroup }
		if err = started.Start(); err != nil { return }
	}
	err = started.Process.Release()
	return
}

// Process creation flags (winbase.h).
const (
	detachedProcess        = 0x00000008
	createNewProcessGroup  = 0x00000200
	createBreakawayFromJob = 0x01000000
)

// relaunch starts the newer copy.
func relaunch( folder string ) ( err error ) {
	err = background( folder )
	return
}
