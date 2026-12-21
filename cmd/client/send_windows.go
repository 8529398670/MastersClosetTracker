package main

import (
	strings "strings"
	binary "encoding/binary"
	errors "errors"
	fmt "fmt"
	image "image"
	math "math"
	runtime "runtime"
	unsafe "unsafe"

	ticket "github.com/8529398670/MastersClosetTracker/cmd/client/ticket"
	windows "golang.org/x/sys/windows"
	registry "golang.org/x/sys/windows/registry"
)

// Windows prints through GDI, its own drawing system: a ticket is one picture,
// at the printer's own dots.
var (
	gdi           = windows.NewLazySystemDLL( "gdi32.dll" )
	createDC      = gdi.NewProc( "CreateDCW" )
	deleteDC      = gdi.NewProc( "DeleteDC" )
	getDeviceCaps = gdi.NewProc( "GetDeviceCaps" )
	startDoc      = gdi.NewProc( "StartDocW" )
	endDoc        = gdi.NewProc( "EndDoc" )
	abortDoc      = gdi.NewProc( "AbortDoc" )
	startPage     = gdi.NewProc( "StartPage" )
	endPage       = gdi.NewProc( "EndPage" )
	stretchDIBits = gdi.NewProc( "StretchDIBits" )

	spooler            = windows.NewLazySystemDLL( "winspool.drv" )
	openPrinter        = spooler.NewProc( "OpenPrinterW" )
	closePrinter       = spooler.NewProc( "ClosePrinter" )
	documentProperties = spooler.NewProc( "DocumentPropertiesW" )
)

// What DocumentProperties is asked to do, and where a printer's preferences
// (DEVMODEW, wingdi.h) keep which sides are printed.
const (
	preferencesOut   = 2 // DM_OUT_BUFFER
	preferencesIn    = 8 // DM_IN_BUFFER
	preferencesOK    = 1 // IDOK
	preferencesLeast = 220 // the size of DEVMODEW, without the driver's own part
	fieldsAt         = 72 // dmFields
	duplexAt         = 94 // dmDuplex
	duplexField      = 0x1000 // DM_DUPLEX
	oneSided         = 1 // DMDUP_SIMPLEX
)

// What GetDeviceCaps is asked for (wingdi.h).
const (
	dotsAcross  = 88 // to an inch
	dotsDown    = 90
	paperWide   = 110 // the whole paper, in dots
	paperHigh   = 111
	marginLeft  = 112 // what the printer cannot reach
	marginTop   = 113
	copySource  = 0x00CC0020
	spoolFailed = math.MaxUint32
)

// docInfo is DOCINFOW.
type docInfo struct {
	size     int32
	name     *uint16
	output   *uint16
	dataType *uint16
	kind     uint32
}

// bitmapInfo is BITMAPINFO with two colors.
type bitmapInfo struct {
	size          uint32
	width         int32
	height        int32
	planes        uint16
	bits          uint16
	compression   uint32
	imageSize     uint32
	across        int32
	down          int32
	colors        uint32
	important     uint32
	black , white uint32
}

// printers are this account's printers, as Windows lists them for older
// programs. A printer on this computer also has a driver and, if Windows found
// it plugged in, a device instance id, which carries a USB printer's serial
// number.
func printers() ( list []printer , err error ) {
	key , err := registry.OpenKey( registry.CURRENT_USER , `Software\Microsoft\Windows NT\CurrentVersion\Devices` , registry.QUERY_VALUE )
	if errors.Is( err , registry.ErrNotExist ) { return nil , nil }
	if err != nil { return }
	defer key.Close()
	names , err := key.ReadValueNames( -1 )
	if err != nil { return }
	usual := ""
	if settings , failed := registry.OpenKey( registry.CURRENT_USER , `Software\Microsoft\Windows NT\CurrentVersion\Windows` , registry.QUERY_VALUE ); failed == nil {
		device , _ , _ := settings.GetStringValue( "Device" )
		usual , _ , _ = strings.Cut( device , "," )
		settings.Close()
	}
	containers , models := devices()
	for _ , name := range names {
		each := printer{ Name: name , Default: name == usual }
		if local , failed := registry.OpenKey( registry.LOCAL_MACHINE , `SYSTEM\CurrentControlSet\Control\Print\Printers\` + name , registry.QUERY_VALUE ); failed == nil {
			each.Model , _ , _ = local.GetStringValue( "Printer Driver" )
			local.Close()
		}
		if plugged , failed := registry.OpenKey( registry.LOCAL_MACHINE , `SYSTEM\CurrentControlSet\Control\Print\Printers\` + name + `\PnPData` , registry.QUERY_VALUE ); failed == nil {
			if id , _ , missing := plugged.GetStringValue( "DeviceInstanceId" ); missing == nil && id != "" { each.ids = append( each.ids , id ) }
			plugged.Close()
		}
		if container := containers[ name ]; container != "" {
			each.Serial = "uuid:" + container
			each.ids = append( each.ids , each.Serial )
			if model := models[ container ]; model != "" { each.Model = model }
		}
		list = append( list , each )
	}
	list = withPins( list )
	return
}

// devices reads what Windows knows of the machines behind its printers: each
// print queue's container, which is the device itself (a network printer's own
// uuid, the same as on a Mac), by the queue's name, and each device's model by
// its container. A renamed queue keeps its container.
func devices() ( containers map[string]string , models map[string]string ) {
	containers , models = map[string]string{} , map[string]string{}
	const enum = `SYSTEM\CurrentControlSet\Enum\`
	// The container of a device that has none of its own.
	const none = "00000000-0000-0000-ffff-ffffffffffff"
	each := func( path string , read func( key registry.Key ) ) {
		parent , err := registry.OpenKey( registry.LOCAL_MACHINE , enum + path , registry.ENUMERATE_SUB_KEYS )
		if err != nil { return }
		defer parent.Close()
		names , _ := parent.ReadSubKeyNames( -1 )
		for _ , name := range names {
			if key , err := registry.OpenKey( registry.LOCAL_MACHINE , enum + path + `\` + name , registry.QUERY_VALUE ); err == nil {
				read( key )
				key.Close()
			}
		}
	}
	container := func( key registry.Key ) ( id string ) {
		id , _ , _ = key.GetStringValue( "ContainerID" )
		id = strings.ToLower( strings.Trim( id , "{}" ) )
		if id == none { id = "" }
		return
	}
	each( `SWD\PRINTENUM` , func( key registry.Key ) {
		name , _ , _ := key.GetStringValue( "FriendlyName" )
		if id := container( key ); name != "" && id != "" { containers[ name ] = id }
	} )
	// The device's own name, such as "Brother MFC-J4535DW [b4220076eedc]",
	// with its address left off; a USB printer's description.
	named := func( key registry.Key ) {
		id := container( key )
		if id == "" || models[ id ] != "" { return }
		model , _ , _ := key.GetStringValue( "FriendlyName" )
		if model == "" {
			model , _ , _ = key.GetStringValue( "DeviceDesc" )
			if _ , after , found := strings.Cut( model , ";" ); found { model = after }
		}
		if open := strings.LastIndex( model , " [" ); open > 0 && strings.HasSuffix( model , "]" ) { model = model[ :open ] }
		models[ id ] = strings.TrimSpace( model )
	}
	each( `SWD\DAFWSDProvider` , named )
	usb , err := registry.OpenKey( registry.LOCAL_MACHINE , enum + `USBPRINT` , registry.ENUMERATE_SUB_KEYS )
	if err == nil {
		kinds , _ := usb.ReadSubKeyNames( -1 )
		usb.Close()
		for _ , kind := range kinds { each( `USBPRINT\` + kind , named ) }
	}
	return
}

// paperIn is the paper set in a printer's preferences, which is what Windows
// prints on, or nothing when the printer cannot be opened.
func paperIn( printer string ) ( ready []paper ) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	driver , err := windows.UTF16PtrFromString( "WINSPOOL" )
	if err != nil { return }
	device , err := windows.UTF16PtrFromString( printer )
	if err != nil { return }
	page , _ , _ := createDC.Call( uintptr( unsafe.Pointer( driver ) ) , uintptr( unsafe.Pointer( device ) ) , 0 , 0 )
	if page == 0 { return }
	defer deleteDC.Call( page )
	has := func( what uintptr ) float64 {
		answer , _ , _ := getDeviceCaps.Call( page , what )
		return float64( int32( answer ) )
	}
	if across , down := has( dotsAcross ) , has( dotsDown ); across > 0 && down > 0 && has( paperWide ) > 0 && has( paperHigh ) > 0 {
		ready = []paper{ { Width: math.Round( has( paperWide ) / across * 100 ) / 100 , Height: math.Round( has( paperHigh ) / down * 100 ) / 100 } }
	}
	return
}

// oneSide sets a printer's preferences, as Windows hands them out, to print on
// one side. The rest of them stays.
func oneSide( preferences []byte ) {
	fields := binary.LittleEndian.Uint32( preferences[ fieldsAt: ] )
	binary.LittleEndian.PutUint32( preferences[ fieldsAt: ] , fields | duplexField )
	binary.LittleEndian.PutUint16( preferences[ duplexAt: ] , oneSided )
}

// separately is a printer's preferences with each ticket on its own sheet,
// whatever the printer is set to: many print on both sides unless told not to.
// Only this job has them.
func separately( device *uint16 ) ( preferences []byte , err error ) {
	var opened uintptr
	if done , _ , failed := openPrinter.Call( uintptr( unsafe.Pointer( device ) ) , uintptr( unsafe.Pointer( &opened ) ) , 0 ); done == 0 {
		err = fmt.Errorf( "the printer cannot be opened: %w" , failed )
		return
	}
	defer closePrinter.Call( opened )
	size , _ , failed := documentProperties.Call( 0 , opened , uintptr( unsafe.Pointer( device ) ) , 0 , 0 , 0 )
	if int32( size ) < preferencesLeast {
		err = fmt.Errorf( "the printer's preferences cannot be read: %w" , failed )
		return
	}
	preferences = make( []byte , int32( size ) )
	at := uintptr( unsafe.Pointer( &preferences[ 0 ] ) )
	if done , _ , failed := documentProperties.Call( 0 , opened , uintptr( unsafe.Pointer( device ) ) , at , 0 , preferencesOut ); int32( done ) != preferencesOK {
		err = fmt.Errorf( "the printer's preferences cannot be read: %w" , failed )
		return
	}
	oneSide( preferences )
	// The driver brings its own part in line.
	if done , _ , failed := documentProperties.Call( 0 , opened , uintptr( unsafe.Pointer( device ) ) , at , at , preferencesIn | preferencesOut ); int32( done ) != preferencesOK {
		err = fmt.Errorf( "the printer did not take one-sided printing: %w" , failed )
	}
	return
}

// send prints tickets on the paper set in the printer's preferences: Windows
// does not say what is in a printer. The speed is also set there.
func send( printer string , _ int , width float64 , height float64 , tickets []ticket.Ticket ) ( on paper , err error ) {
	on , err = spool( printer , "" , width , height , tickets )
	return
}

// spool prints to a file when output names one, for a printer that can.
func spool( printer string , output string , width float64 , height float64 , tickets []ticket.Ticket ) ( on paper , err error ) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	driver , err := windows.UTF16PtrFromString( "WINSPOOL" )
	if err != nil { return }
	device , err := windows.UTF16PtrFromString( printer )
	if err != nil { return }
	title , err := windows.UTF16PtrFromString( "Closet ticket" )
	if err != nil { return }
	preferences , err := separately( device )
	if err != nil { return }
	page , _ , failed := createDC.Call( uintptr( unsafe.Pointer( driver ) ) , uintptr( unsafe.Pointer( device ) ) , 0 , uintptr( unsafe.Pointer( &preferences[ 0 ] ) ) )
	if page == 0 {
		err = fmt.Errorf( "the printer cannot be opened: %w" , failed )
		return
	}
	defer deleteDC.Call( page )
	has := func( what uintptr ) ( dots int ) {
		answer , _ , _ := getDeviceCaps.Call( page , what )
		dots = int( int32( answer ) )
		return
	}
	across , down := float64( has( dotsAcross ) ) , float64( has( dotsDown ) )
	wide , high := has( paperWide ) , has( paperHigh )
	if across <= 0 || down <= 0 || wide <= 0 || high <= 0 {
		err = errors.New( "the printer does not say what paper it has" )
		return
	}
	on = paper{ Width: float64( wide ) / across , Height: float64( high ) / down }
	// Paper set on its side gets the ticket on its side.
	turned := ( on.Width > on.Height ) != ( width > height )
	if turned { width , height , across , down = math.Min( width , on.Height ) , math.Min( height , on.Width ) , down , across } else { width , height = math.Min( width , on.Width ) , math.Min( height , on.Height ) }

	document := docInfo{ name: title }
	document.size = int32( unsafe.Sizeof( document ) )
	if output != "" {
		if document.output , err = windows.UTF16PtrFromString( output ); err != nil { return }
	}
	if started , _ , failed := startDoc.Call( page , uintptr( unsafe.Pointer( &document ) ) ); int32( started ) <= 0 {
		err = fmt.Errorf( "the printer did not take the ticket: %w" , failed )
		return
	}
	err = ticket.Dots( width , height , across , down , tickets , func( drawn *image.Gray ) ( err error ) {
		if turned { drawn = turn( drawn ) }
		if done , _ , failed := startPage.Call( page ); int32( done ) <= 0 {
			err = fmt.Errorf( "the page did not start: %w" , failed )
			return
		}
		size := drawn.Bounds().Size()
		left , top := ( wide - size.X ) / 2 - has( marginLeft ) , ( high - size.Y ) / 2 - has( marginTop )
		info := bitmapInfo{ width: int32( size.X ) , height: int32( size.Y ) , planes: 1 , bits: 1 , colors: 2 , white: 0xffffff }
		info.size = uint32( unsafe.Offsetof( info.black ) )
		dots := bits( drawn )
		lines , _ , failed := stretchDIBits.Call( page , uintptr( left ) , uintptr( top ) , uintptr( size.X ) , uintptr( size.Y ) ,
			0 , 0 , uintptr( size.X ) , uintptr( size.Y ) , uintptr( unsafe.Pointer( &dots[ 0 ] ) ) , uintptr( unsafe.Pointer( &info ) ) , 0 , copySource )
		if lines == 0 || uint32( lines ) == spoolFailed {
			err = fmt.Errorf( "the ticket could not be drawn: %w" , failed )
			return
		}
		if done , _ , failed := endPage.Call( page ); int32( done ) <= 0 { err = fmt.Errorf( "the page did not end: %w" , failed ) }
		return
	} )
	if err != nil {
		abortDoc.Call( page )
		return
	}
	if ended , _ , failed := endDoc.Call( page ); int32( ended ) <= 0 { err = fmt.Errorf( "the ticket was not sent: %w" , failed ) }
	return
}
