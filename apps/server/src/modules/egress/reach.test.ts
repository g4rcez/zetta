import { describe, expect, test } from "bun:test";
import { containerReach, gatewayOf } from "./reach";

const docker = [
  { Name: "bridge", IPAM: { Config: [{ Subnet: "172.17.0.0/16", Gateway: "172.17.0.1" }] } },
];
const podman = [{ name: "podman", subnets: [{ subnet: "10.88.0.0/16", gateway: "10.88.0.1" }] }];

/** `podman network inspect podman` as a Podman 5 machine (Fedora, netavark) printed it, with the container list left out. */
const podmanReal = [
  {
    name: "podman",
    driver: "bridge",
    network_interface: "podman0",
    subnets: [{ subnet: "10.88.0.0/16", gateway: "10.88.0.1" }],
    ipv6_enabled: false,
    internal: false,
    dns_enabled: false,
    ipam_options: { driver: "host-local" },
    containers: {
      abc: {
        name: "one",
        interfaces: { eth0: { subnets: [{ ipnet: "10.88.0.101/16", gateway: "10.88.0.1" }] } },
      },
    },
  },
];

describe("gatewayOf", () => {
  test("reads the output a real Podman machine printed, not the address of a container on it", () => {
    expect(gatewayOf(podmanReal)).toBe("10.88.0.1");
  });
  test("reads Docker's and Podman's network descriptions", () => {
    expect(gatewayOf(docker)).toBe("172.17.0.1");
    expect(gatewayOf(podman)).toBe("10.88.0.1");
  });
  test("anything else is no address", () => {
    expect(gatewayOf([])).toBeUndefined();
    expect(gatewayOf(null)).toBeUndefined();
    expect(gatewayOf([{ IPAM: { Config: [{ Gateway: "not-an-ip" }] } }])).toBeUndefined();
    expect(gatewayOf([{ subnets: [{ gateway: "fe80::1" }] }])).toBeUndefined();
  });
  test("never an address that would listen on every interface, on loopback, or outside the private ranges", () => {
    for (const bad of [
      "0.0.0.0",
      "127.0.0.1",
      "8.8.8.8",
      "172.32.0.1",
      "10.0.0.256",
      "255.255.255.255",
    ])
      expect(gatewayOf([{ subnets: [{ gateway: bad }] }])).toBeUndefined();
    for (const good of ["10.88.0.1", "172.16.0.1", "172.31.255.254", "192.168.1.1"])
      expect(gatewayOf([{ subnets: [{ gateway: good }] }])).toBe(good);
  });
});

describe("containerReach", () => {
  const base = { bin: "docker", network: "bridge" };
  test("on a Mac or Windows the VM forwards its host name to loopback", async () => {
    expect(await containerReach({ ...base, platform: "darwin", engine: "podman" })).toEqual({
      bind: "127.0.0.1",
      name: "host.containers.internal",
    });
    expect(await containerReach({ ...base, platform: "win32", engine: "docker" })).toEqual({
      bind: "127.0.0.1",
      name: "host.docker.internal",
    });
  });
  test("on Linux the container reaches the bridge's gateway, which the proxy listens on", async () => {
    const asked: string[] = [];
    const inspect = async (_bin: string, network: string) => (asked.push(network), docker);
    expect(await containerReach({ ...base, platform: "linux", engine: "docker", inspect })).toEqual(
      {
        bind: "172.17.0.1",
        name: "172.17.0.1",
      },
    );
    expect(asked).toEqual(["bridge"]);
  });
  test("Podman's default network is called podman", async () => {
    const asked: string[] = [];
    const inspect = async (_b: string, n: string) => (asked.push(n), podman);
    expect(await containerReach({ ...base, platform: "linux", engine: "podman", inspect })).toEqual(
      {
        bind: "10.88.0.1",
        name: "10.88.0.1",
      },
    );
    expect(asked).toEqual(["podman"]);
  });
  test("a network that cannot be read, or none, or one with no network, gives nothing", async () => {
    const broken = async () => {
      throw new Error("no engine");
    };
    expect(
      await containerReach({ ...base, platform: "linux", engine: "docker", inspect: broken }),
    ).toBeUndefined();
    expect(
      await containerReach({ ...base, network: "none", platform: "darwin", engine: "docker" }),
    ).toBeUndefined();
  });
  test("the host's own network needs no bridge", async () => {
    expect(
      await containerReach({ ...base, network: "host", platform: "linux", engine: "docker" }),
    ).toEqual({
      bind: "127.0.0.1",
      name: "127.0.0.1",
    });
  });
});
