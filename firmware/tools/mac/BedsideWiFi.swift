import AppKit
import CoreWLAN
import CoreLocation
import Network

// Accessible only on this Mac. No user-supplied SSID, URL or password is accepted.
let allowedOrigins = ["http://localhost:5080","http://127.0.0.1:5080"]
let radio = DispatchQueue(label:"bedside.wifi")
let root = FileManager.default.homeDirectoryForCurrentUser
    .appendingPathComponent("Library/Application Support/MRTS1053/boards")
let location = CLLocationManager()
var permission = false
var joined: String?
var previous: String?

func valid(_ id:String) -> Bool {
    id.range(of:"^P6-[A-F0-9]{16}$",options:.regularExpression) != nil && id.count == 19
}

func key(_ id:String) -> String? {
    guard valid(id), let value=try? String(contentsOf: root.appendingPathComponent(id),encoding:.utf8),
        value.count == 32, value.allSatisfy({$0.isHexDigit}) else { return nil }
    return value
}

func boardID(_ ssid:String?) -> String? {
    guard let name=ssid, name.hasPrefix("Bedside-") else { return nil }
    let id="P6-"+name.dropFirst(8)
    return valid(id) ? id : nil
}

// Reuse the scan made before association so Step 3 opens immediately.
func wardNetworks(_ networks:Set<CWNetwork>, preferred:String?) -> [String:Any] {
    var strengths=[Data:Int]()
    for network in networks {
        guard network.wlanChannel?.channelBand == .band2GHz,
              network.supportsSecurity(.wpa2Personal),
              let data=network.ssidData, (1...32).contains(data.count),
              let name=String(data:data,encoding:.utf8), boardID(name)==nil,
              name.rangeOfCharacter(from:.controlCharacters)==nil else { continue }
        strengths[data]=max(strengths[data] ?? Int.min,network.rssiValue)
    }
    let names=strengths.sorted { $0.value > $1.value }.map { String(decoding:$0.key,as:UTF8.self) }
    let selected=names.first { $0.utf8.elementsEqual((preferred ?? "").utf8) }
    return ["status":"ok","networks":names,"preferred":selected ?? ""]
}

func operate(_ path:String) -> [String:Any] {
    guard permission else { return ["status":"permission"] }
    guard let wifi=CWWiFiClient.shared().interface(), wifi.powerOn() else { return ["status":"wifiOff"] }
    let current=boardID(wifi.ssid())
    if path == "/status" {
        return ["status":"ok","deviceId":current ?? "", "ward":previous != nil && previous == wifi.ssid()]
    }
    if path == "/return" {
        if joined != nil && current == joined { wifi.disassociate() }
        joined=nil
        return ["status":"returning"]
    }
    guard path == "/networks" || path == "/scan" || path.hasPrefix("/connect/") else { return ["status":"invalid"] }
    do {
        let networks=try wifi.scanForNetworks(withSSID:nil)
        if path == "/networks" {
            return wardNetworks(networks,preferred:current == nil ? wifi.ssid() : previous)
        }
        let matches=networks.compactMap { network -> (String,CWNetwork)? in
            guard let id=boardID(network.ssid), network.supportsSecurity(.wpa2Personal) else { return nil }
            return (id,network)
        }
        if path == "/scan" {
            let devices=Set(matches.map{$0.0}).sorted().map { id -> [String:Any] in
                ["deviceId":id,"enrolled":key(id) != nil]
            }
            return ["status":"ok","boards":devices]
        }
        let id=String(path.dropFirst(9))
        guard let password=key(id) else { return ["status":"unenrolled"] }
        let found=matches.filter{$0.0==id}
        guard found.count == 1, let network=found.first?.1 else { return ["status":"unavailable"] }
        if current != id {
            if current == nil { previous=wifi.ssid() }
            try wifi.associate(to:network,password:password)
        }
        joined=id
        guard boardID(wifi.ssid()) == id else { return ["status":"unavailable"] }
        var result=wardNetworks(networks,preferred:previous)
        result["status"]="connected"
        result["deviceId"]=id
        return result
    } catch { return ["status":"wifiError"] }
}

func respond(_ connection:NWConnection,_ request:String) {
    let lines=request.components(separatedBy:"\r\n")
    var fields=[String:String]()
    for line in lines.dropFirst() {
        if line.isEmpty { break }
        let parts=line.split(separator:":",maxSplits:1)
        if parts.count==2 { fields[parts[0].lowercased()]=parts[1].trimmingCharacters(in:.whitespaces) }
    }
    let parts=lines[0].split(separator:" ")
    guard parts.count==3, fields["host"]=="127.0.0.1:5082",
          let origin=fields["origin"], allowedOrigins.contains(origin),
          parts[0]=="OPTIONS" || (parts[0]=="POST" && fields["x-bedside-setup"]=="1") else {
        connection.cancel()
        return
    }
    radio.async {
        let result:[String:Any]=parts[0]=="OPTIONS" ? [:] : operate(String(parts[1]))
        guard let data=try? JSONSerialization.data(withJSONObject:result) else { connection.cancel(); return }
        var headers="HTTP/1.1 200 OK\r\nCache-Control: no-store\r\nConnection: close\r\n"
        headers+="Access-Control-Allow-Origin: "+origin+"\r\nAccess-Control-Allow-Methods: POST, OPTIONS\r\n"
        headers+="Access-Control-Allow-Headers: X-Bedside-Setup\r\nAccess-Control-Allow-Private-Network: true\r\n"
        headers+="Content-Type: application/json\r\nContent-Length: "+String(data.count)+"\r\n\r\n"
        connection.send(content:Data(headers.utf8)+data,completion:.contentProcessed{ _ in connection.cancel() })
    }
}

func readHeaders(_ connection:NWConnection,_ prior:Data=Data()) {
    connection.receive(minimumIncompleteLength:1,maximumLength:8192-prior.count) { bytes,_,done,error in
        guard let bytes=bytes, error==nil else { connection.cancel(); return }
        let data=prior+bytes
        if let text=String(data:data,encoding:.utf8), text.contains("\r\n\r\n") { respond(connection,text) }
        else if !done && data.count<8192 { readHeaders(connection,data) }
        else { connection.cancel() }
    }
}

final class Permissions:NSObject,CLLocationManagerDelegate {
    func locationManagerDidChangeAuthorization(_ manager:CLLocationManager) {
        let granted=manager.authorizationStatus == .authorizedAlways
        radio.async { permission=granted }
    }
}
let app=NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate=Permissions()
location.delegate=delegate
delegate.locationManagerDidChangeAuthorization(location)
if location.authorizationStatus == .notDetermined { location.requestWhenInUseAuthorization() }
let params=NWParameters.tcp
params.requiredLocalEndpoint = .hostPort(host:"127.0.0.1",port:5082)
let listener=try NWListener(using:params)
listener.newConnectionHandler={ connection in
    connection.start(queue:.main)
    DispatchQueue.main.asyncAfter(deadline:.now()+35) { connection.cancel() }
    readHeaders(connection)
}
listener.stateUpdateHandler={ state in if case .failed=state { exit(1) } }
listener.start(queue:.main)
app.run()
