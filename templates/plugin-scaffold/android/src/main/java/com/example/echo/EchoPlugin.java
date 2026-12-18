package com.example.echo;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "Echo")
public final class EchoPlugin extends Plugin {
    @PluginMethod
    public void echo(PluginCall call) {
        call.resolve(new JSObject().put("text", call.getString("text", "")));
    }
}
