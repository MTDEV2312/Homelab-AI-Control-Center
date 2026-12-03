// @vitest-environment happy-dom
import { describe, it, expect } from "vitest";
import { mount } from "@vue/test-utils";
import AccessControlPanel from "../../src/components/AccessControlPanel.vue";

describe("AccessControlPanel component", () => {
  const sampleUsers = [
    {
      id: "u-admin",
      username: "alice",
      role: "admin" as const,
      disabled: false,
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-01T00:00:00Z",
    },
    {
      id: "u-op",
      username: "bob",
      role: "operator" as const,
      disabled: false,
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-01T00:00:00Z",
    },
  ];

  const sampleTokens = [
    {
      id: "t-1",
      name: "claude-cli",
      tokenPrefix: "hacc_abc1234",
      scope: "agent:propose" as const,
      createdBy: "u-admin",
      createdAt: "2026-12-01T00:00:00Z",
    },
  ];

  it("lists users, prevents self-deletion, and emits createUser / updateUser / deleteUser", async () => {
    const wrapper = mount(AccessControlPanel, {
      props: {
        users: sampleUsers,
        tokens: sampleTokens,
        currentUserId: "u-admin",
      },
    });

    expect(wrapper.text()).toContain("alice");
    expect(wrapper.text()).toContain("bob");

    const deleteButtons = wrapper.findAll("button").filter((b) => b.text() === "Delete");
    expect(deleteButtons[0].attributes("disabled")).toBeDefined();
    expect(deleteButtons[1].attributes("disabled")).toBeUndefined();

    await deleteButtons[1].trigger("click");
    expect(wrapper.emitted("deleteUser")?.[0]).toEqual(["u-op"]);

    await wrapper.find("#new-user-username").setValue("carol");
    await wrapper.find("#new-user-password").setValue("viewer-pass-123");
    await wrapper.find("#new-role-viewer").setValue(true);
    await wrapper.find('form[action="/api/auth/users"]').trigger("submit.prevent");

    expect(wrapper.emitted("createUser")?.[0]).toEqual([
      { username: "carol", password: "viewer-pass-123", role: "viewer" },
    ]);
  });

  it("reveals newly created token once, emits createToken, dismissToken, and revokeToken", async () => {
    const wrapper = mount(AccessControlPanel, {
      props: {
        users: sampleUsers,
        tokens: sampleTokens,
        currentUserId: "u-admin",
        newlyCreatedToken: "hacc_secret_once_12345",
      },
    });

    expect(wrapper.find(".token-plaintext").text()).toBe("hacc_secret_once_12345");
    const dismissBtn = wrapper.findAll("button").find((b) => b.text() === "Dismiss")!;
    await dismissBtn.trigger("click");
    expect(wrapper.emitted("dismissToken")).toBeTruthy();

    await wrapper.find("#new-token-name").setValue("observer");
    await wrapper.find("#token-scope-propose").setValue(true);
    await wrapper.find('form[action="/api/auth/tokens"]').trigger("submit.prevent");

    expect(wrapper.emitted("createToken")?.[0]).toEqual([
      { name: "observer", scope: "agent:propose" },
    ]);

    const revokeBtn = wrapper.findAll("button").find((b) => b.text() === "Revoke")!;
    await revokeBtn.trigger("click");
    expect(wrapper.emitted("revokeToken")?.[0]).toEqual(["t-1"]);
  });
});
