"use client";

import * as React from "react";
import Link from "next/link";
import { Sparkles, ArrowRight, Menu, X } from "lucide-react";
import { Button } from "@/components/ui/button";

export const PublicNavbar = () => {
  const [isMobileMenuOpen, setIsMobileMenuOpen] = React.useState(false);

  return (
    <header className="sticky top-0 z-40 w-full backdrop-blur-md bg-[#faf9f6]/90 border-b border-stone-200/60 transition-all">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 sm:h-20 flex items-center justify-between">
        {/* Brand Logo */}
        <Link href="/" className="flex items-center gap-3 group">
          <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-2xl bg-kami-600 flex items-center justify-center text-white shadow-soft group-hover:bg-kami-700 transition">
            <Sparkles className="w-4 h-4 sm:w-5 sm:h-5 text-kami-100" />
          </div>
          <div className="flex flex-col">
            <span className="font-serif text-lg sm:text-xl font-medium text-stone-900 tracking-tight">
              Kami<span className="text-kami-600 font-normal italic">Flow</span>
            </span>
            <span className="text-[9px] sm:text-[10px] text-stone-500 font-medium tracking-widest uppercase">
              Voor de Beautysector
            </span>
          </div>
        </Link>

        {/* Navigation Links (Desktop) */}
        <nav className="hidden md:flex items-center gap-8 text-sm font-medium text-stone-600">
          <Link
            href="#waarom-kamiflow"
            className="hover:text-kami-700 transition"
          >
            Waarom KamiFlow
          </Link>
          <Link
            href="#hoe-het-werkt"
            className="hover:text-kami-700 transition"
          >
            Hoe het werkt
          </Link>
          <Link
            href="#boekhouding"
            className="hover:text-kami-700 transition"
          >
            Koppelingen
          </Link>
          <Link
            href="#faq"
            className="hover:text-kami-700 transition"
          >
            Veelgestelde Vragen
          </Link>
        </nav>

        {/* Right CTA & Mobile Hamburger */}
        <div className="flex items-center gap-2 sm:gap-3">
          <Link href="/login">
            <Button variant="ghost" size="sm" className="text-stone-700 text-xs sm:text-sm">
              Inloggen
            </Button>
          </Link>
          <Link href="/dashboard" className="hidden sm:inline-flex">
            <Button size="sm" className="group shadow-soft">
              Open Dashboard
              <ArrowRight className="w-4 h-4 ml-1 group-hover:translate-x-0.5 transition-transform" />
            </Button>
          </Link>
          <button
            type="button"
            onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
            className="md:hidden p-2 rounded-xl text-stone-600 hover:text-stone-900 hover:bg-stone-100 transition"
            aria-label={isMobileMenuOpen ? "Menu sluiten" : "Menu openen"}
            aria-expanded={isMobileMenuOpen}
          >
            {isMobileMenuOpen ? (
              <X className="w-5 h-5 text-stone-800" />
            ) : (
              <Menu className="w-5 h-5 text-stone-800" />
            )}
          </button>
        </div>
      </div>

      {/* Mobile Drawer Navigation */}
      {isMobileMenuOpen && (
        <div className="md:hidden border-t border-stone-200/80 bg-[#faf9f6] px-4 pt-3 pb-6 space-y-4 shadow-lg animate-in slide-in-from-top-2 duration-200">
          <nav className="flex flex-col space-y-1">
            <Link
              href="#waarom-kamiflow"
              onClick={() => setIsMobileMenuOpen(false)}
              className="px-3 py-2.5 rounded-xl text-sm font-medium text-stone-700 hover:text-kami-700 hover:bg-stone-100/80 transition"
            >
              Waarom KamiFlow
            </Link>
            <Link
              href="#hoe-het-werkt"
              onClick={() => setIsMobileMenuOpen(false)}
              className="px-3 py-2.5 rounded-xl text-sm font-medium text-stone-700 hover:text-kami-700 hover:bg-stone-100/80 transition"
            >
              Hoe het werkt
            </Link>
            <Link
              href="#boekhouding"
              onClick={() => setIsMobileMenuOpen(false)}
              className="px-3 py-2.5 rounded-xl text-sm font-medium text-stone-700 hover:text-kami-700 hover:bg-stone-100/80 transition"
            >
              Koppelingen
            </Link>
            <Link
              href="#faq"
              onClick={() => setIsMobileMenuOpen(false)}
              className="px-3 py-2.5 rounded-xl text-sm font-medium text-stone-700 hover:text-kami-700 hover:bg-stone-100/80 transition"
            >
              Veelgestelde Vragen
            </Link>
          </nav>
          <div className="pt-2 border-t border-stone-200/60 flex flex-col gap-2">
            <Link
              href="/dashboard"
              onClick={() => setIsMobileMenuOpen(false)}
              className="w-full"
            >
              <Button size="sm" className="w-full justify-center group shadow-soft bg-kami-600 hover:bg-kami-700 text-white">
                Open Dashboard
                <ArrowRight className="w-4 h-4 ml-1 group-hover:translate-x-0.5 transition-transform" />
              </Button>
            </Link>
          </div>
        </div>
      )}
    </header>
  );
};
